// The fund's side of LP onboarding, shared by api/lps/onboarding, api/lps/onboarding/request and the
// MCP tools lp_onboarding, lp_onboarding_review, lp_onboarding_set_kinds and lp_onboarding_request
// (lib/agent/lp-relations-tools.ts), so both doors read, review and ask the same way.
//
// Each takes the caller's LP scope (lib/access/lp-scope.ts) and the person acting; the route or the
// tool has already checked their grant.

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  buildOnboardingMatrix, normalizeKinds, isOnboardingKind, isOnboardingStatus, REVIEW_STATUSES,
  DEFAULT_ONBOARDING_KINDS, ONBOARDING_KINDS, ONBOARDING_KIND_LABEL, ONBOARDING_STATUS_LABEL, loadClosingsByEntity, sortByClosing,
  closingPhrase, type OnboardingEntity, type OnboardingItemRow,
} from '@/lib/lp-onboarding'
import { canRecordTaxForms, parseTaxFormInput, recordTaxForm } from '@/lib/lp-onboarding-tax'
import { logOnboardingEvent, attachItemDocument, loadItemDocuments } from '@/lib/lp-onboarding-audit'
import { emailLpReview } from '@/lib/lp-onboarding-notify'
import { getOutboundConfig, sendOutboundEmail } from '@/lib/email'
import { resolveLpRecipients } from '@/lib/lp-recipients'
import { buildLpEmailHtml, siteUrl } from '@/lib/lp-email'
import { logDelivery } from '@/lib/lp-deliveries'
import { runPool } from '@/lib/async-pool'
import { lpVisible, type LpScope } from '@/lib/access/lp-scope'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'

export interface OnboardingActor { fundId: string; userId: string; role: string }

/**
 * The checklist: every entity against the fund's required kinds, with each item's status, document
 * and note; the requirement set; and whether each entity's investor has a portal account.
 */
export async function loadOnboardingChecklist(admin: SupabaseClient, who: OnboardingActor, lp: LpScope): Promise<Outcome<any>> {
  const fundId = who.fundId
  const a = admin as any

  const [{ data: fs }, { data: allEntities, error: entErr }, { data: allItems }, { data: links }] = await Promise.all([
    a.from('fund_settings').select('lp_onboarding_kinds, lp_portal_enabled').eq('fund_id', fundId).maybeSingle(),
    a.from('lp_entities').select('id, entity_name, investor_id, partner_class, onboarding_excluded, entity_type, formation_jurisdiction, address_line1, address_line2, city, region, postal_code, country, notice_email, signatories, profile_notes, profile_updated_at, lp_investors(name, contact_name, contact_email, contact_phone)').eq('fund_id', fundId).order('entity_name'),
    a.from('lp_onboarding_items').select('id, lp_entity_id, kind, status, document_id, submitted_at, reviewed_at, expires_on, note').eq('fund_id', fundId),
    a.from('lp_account_links').select('lp_investor_id, lp_accounts(status)').eq('fund_id', fundId),
  ])
  if (entErr) return dbFail(entErr, 'lps-onboarding')
  const entities = ((allEntities as any[]) ?? []).filter(e => lpVisible(lp.entityIds, e.id))
  const items = ((allItems as any[]) ?? []).filter(i => lpVisible(lp.entityIds, i.lp_entity_id))
  const profileById = new Map<string, { entity: Record<string, unknown>; investor: Record<string, unknown> }>()
  for (const e of (entities ?? []) as any[]) {
    profileById.set(e.id, {
      entity: {
        entity_type: e.entity_type ?? null, formation_jurisdiction: e.formation_jurisdiction ?? null, address_line1: e.address_line1 ?? null, address_line2: e.address_line2 ?? null,
        city: e.city ?? null, region: e.region ?? null, postal_code: e.postal_code ?? null, country: e.country ?? null, notice_email: e.notice_email ?? null,
        signatories: Array.isArray(e.signatories) ? e.signatories : [], profile_notes: e.profile_notes ?? null, profile_updated_at: e.profile_updated_at ?? null,
      },
      investor: { contact_name: e.lp_investors?.contact_name ?? null, contact_email: e.lp_investors?.contact_email ?? null, contact_phone: e.lp_investors?.contact_phone ?? null },
    })
  }

  const kinds = fs?.lp_onboarding_kinds == null ? DEFAULT_ONBOARDING_KINDS : normalizeKinds(fs.lp_onboarding_kinds)
  const closings = await loadClosingsByEntity(a, ((entities ?? []) as any[]).map(e => e.id), lp.scope.vehicleNames)
  const excludedEntities = ((entities ?? []) as any[]).filter(e => e.onboarding_excluded).map(e => ({
    id: e.id, name: e.entity_name, investorName: e.lp_investors?.name ?? '', partnerClass: e.partner_class ?? 'lp',
  }))
  const list: OnboardingEntity[] = ((entities ?? []) as any[]).filter(e => !e.onboarding_excluded).map(e => ({
    id: e.id, name: e.entity_name, investorId: e.investor_id, investorName: e.lp_investors?.name ?? '',
    closing: closings.get(e.id) ?? null, partnerClass: e.partner_class ?? 'lp',
  }))
  const rows = sortByClosing(buildOnboardingMatrix(list, kinds, (items ?? []) as OnboardingItemRow[]))

  // Which investors can actually be asked: one with an account that is invited or active.
  const accountByInvestor = new Map<string, string>()
  for (const l of (links ?? []) as any[]) {
    const st = l.lp_accounts?.status as string | undefined
    if (!st || st === 'disabled') continue
    const prev = accountByInvestor.get(l.lp_investor_id)
    if (prev !== 'active') accountByInvestor.set(l.lp_investor_id, st)
  }

  // Titles for the attached documents, for the review list, and every file on each item.
  const docIds = rows.flatMap(r => r.items.map(i => i.documentId)).filter((x): x is string => !!x)
  const titles = new Map<string, { title: string; file_name: string; mime_type: string | null }>()
  if (docIds.length) {
    const { data: docs } = await a.from('lp_documents').select('id, title, file_name, mime_type').in('id', docIds)
    for (const d of (docs ?? []) as any[]) titles.set(d.id, { title: d.title, file_name: d.file_name, mime_type: d.mime_type })
  }
  const docsByItem = await loadItemDocuments(admin, rows.flatMap(r => r.items.map(i => i.itemId)).filter((x): x is string => !!x))

  const { can: canRecordTax } = await canRecordTaxForms(admin, fundId, who.userId, who.role)

  return done({
    portalEnabled: !!fs?.lp_portal_enabled,
    canRecordTax,
    excluded: excludedEntities,
    kinds,
    allKinds: ONBOARDING_KINDS.map(k => ({ kind: k, label: ONBOARDING_KIND_LABEL[k] })),
    entities: rows.map(r => ({
      ...r,
      accountStatus: accountByInvestor.get(r.investorId) ?? null,
      profile: profileById.get(r.id) ?? null,
      items: r.items.map(i => ({
        ...i,
        document: i.documentId ? (titles.get(i.documentId) ?? null) : null,
        documents: i.itemId ? (docsByItem.get(i.itemId) ?? []) : [],
      })),
    })),
  })
}

/** Set the fund's required onboarding document kinds. */
export async function setOnboardingKinds(admin: SupabaseClient, fundId: string, body: any): Promise<Outcome<any>> {
  if (!Array.isArray(body.kinds)) return fail(400, 'kinds must be a list')
  const bad = body.kinds.filter((k: unknown) => !isOnboardingKind(k))
  if (bad.length) return fail(400, `Unknown kind: ${String(bad[0])}`)
  const kinds = normalizeKinds(body.kinds)

  const { error } = await (admin as any)
    .from('fund_settings')
    .upsert({ fund_id: fundId, lp_onboarding_kinds: kinds }, { onConflict: 'fund_id' })
  if (error) return dbFail(error, 'lps-onboarding')
  return done({ ok: true, kinds })
}

/**
 * Review one item: verify, reject (with a note the LP sees, and an email telling them), waive, or
 * put it back to outstanding. Verifying wire instructions needs the callback; verifying a tax form
 * with `tax` records the partner's tax form too when the caller holds tax-reporting write.
 */
export async function reviewOnboardingItem(admin: SupabaseClient, who: OnboardingActor, lp: LpScope, body: any): Promise<Outcome<any>> {
  const fundId = who.fundId
  const a = admin as any
  const entityId = typeof body.lp_entity_id === 'string' ? body.lp_entity_id : ''
  const kind = body.kind
  const status = body.status
  if (!entityId) return fail(400, 'lp_entity_id is required')
  if (!lpVisible(lp.entityIds, entityId)) return fail(404, 'Entity not found')
  if (!isOnboardingKind(kind)) return fail(400, 'Unknown kind')
  if (!isOnboardingStatus(status) || !REVIEW_STATUSES.includes(status)) {
    return fail(400, `status must be one of ${REVIEW_STATUSES.join(', ')}`)
  }
  let note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : null
  // Wire instructions are paid against, so verifying them is a callback to a number the fund
  // already holds, not a look at the file. The callback is required and written into the note.
  if (kind === 'wire_instructions' && status === 'verified') {
    const cb = body.callback && typeof body.callback === 'object' ? body.callback as Record<string, unknown> : {}
    const contact = typeof cb.contact === 'string' ? cb.contact.trim().slice(0, 200) : ''
    const phone = typeof cb.phone === 'string' ? cb.phone.trim().slice(0, 60) : ''
    const spokeOn = typeof cb.spoke_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(cb.spoke_on) ? cb.spoke_on : ''
    if (!contact || !phone || !spokeOn) {
      return fail(400, 'Verifying wire instructions needs the callback: who you spoke to, the number you called, and the date.')
    }
    note = `Callback verified: spoke with ${contact} at ${phone} on ${spokeOn}.${note ? ` ${note}` : ''}`.slice(0, 2000)
  }
  const expiresOn = typeof body.expires_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.expires_on) ? body.expires_on : null
  if (status === 'rejected' && !note) return fail(400, 'Say why it was sent back — the LP sees the note.')

  // The entity must be this fund's. Never trust the body's scope.
  const { data: entity } = await a.from('lp_entities').select('id, entity_name, investor_id').eq('id', entityId).eq('fund_id', fundId).maybeSingle()
  if (!entity) return fail(404, 'Entity not found in your fund')
  const { data: prev } = await a.from('lp_onboarding_items').select('id, status').eq('fund_id', fundId).eq('lp_entity_id', entityId).eq('kind', kind).maybeSingle()

  // A document attached here was uploaded through /api/lps/documents; it must be this fund's too,
  // or an id from another fund would be filed against this partner.
  let documentId: string | null | undefined = undefined
  if (body.document_id === null) documentId = null
  else if (typeof body.document_id === 'string' && body.document_id) {
    const { data: doc } = await a.from('lp_documents').select('id').eq('id', body.document_id).eq('fund_id', fundId).maybeSingle()
    if (!doc) return fail(404, 'Document not found in your fund')
    documentId = doc.id
  }

  const now = new Date().toISOString()
  const row: Record<string, unknown> = {
    fund_id: fundId, lp_entity_id: entityId, kind, status,
    note, expires_on: expiresOn,
    reviewed_by: who.userId, reviewed_at: now, updated_at: now,
  }
  if (documentId !== undefined) row.document_id = documentId
  // Back to outstanding clears the review, not the file: the LP can see what they sent.
  if (status === 'outstanding') { row.reviewed_by = null; row.reviewed_at = null; row.expires_on = null }

  // A tax form's facts, validated before anything is written.
  const parsedTax = kind === 'tax_form' && status === 'verified' ? parseTaxFormInput(body.tax) : null
  if (parsedTax && 'error' in parsedTax) return fail(400, parsedTax.error)

  const { data: saved, error } = await a
    .from('lp_onboarding_items')
    .upsert(row, { onConflict: 'fund_id,lp_entity_id,kind' })
    .select('id, status, document_id, note, expires_on, reviewed_at')
    .single()
  if (error) return dbFail(error, 'lps-onboarding')

  if (documentId) await attachItemDocument(admin, { fundId, itemId: saved.id, documentId, addedByUser: who.userId })
  await logOnboardingEvent(admin, {
    fundId, itemId: saved.id, lpEntityId: entityId, kind,
    action: status === 'outstanding' ? 'reset' : status, fromStatus: prev?.status ?? 'outstanding', toStatus: status,
    note, documentId: documentId ?? null, actorUserId: who.userId,
  })
  // A send-back is told to the LP, not left for them to discover.
  let lpEmailed: boolean | null = null
  if (status === 'rejected') {
    const r = await emailLpReview(admin, { fundId, lpInvestorId: entity.investor_id, lpEntityId: entityId, entityName: entity.entity_name, kind, note, sentBy: who.userId })
    lpEmailed = r.sent
  }

  let taxFormId: string | null = null
  let taxSkipped = false
  if (parsedTax && 'input' in parsedTax) {
    const { can } = await canRecordTaxForms(admin, fundId, who.userId, who.role)
    if (!can) taxSkipped = true
    else {
      const rec = await recordTaxForm(admin, { fundId, lpEntityId: entityId, documentId: saved.document_id ?? null, userId: who.userId, input: parsedTax.input })
      if ('error' in rec) return fail(500, rec.error)
      taxFormId = rec.id
    }
  }
  return done({ ok: true, item: saved, taxFormId, taxSkipped, lpEmailed })
}

/**
 * Ask LPs for what they still owe: one email per LP account (authorized users Cc'd), or the
 * relationship contact when there is no account, listing each entity's outstanding and sent-back
 * items. `preview: true` returns the exact addresses and items without sending.
 */
export async function requestOnboardingItems(adminClient: SupabaseClient, who: OnboardingActor, lp: LpScope, body: any): Promise<Outcome<any>> {
  const admin = adminClient as any
  const fundId = who.fundId
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 5000) : ''

  const [{ data: fs }, { data: entities }, { data: items }, { data: fund }] = await Promise.all([
    admin.from('fund_settings').select('lp_onboarding_kinds, lp_portal_enabled').eq('fund_id', fundId).maybeSingle(),
    admin.from('lp_entities').select('id, entity_name, investor_id, lp_investors(name)').eq('fund_id', fundId).eq('onboarding_excluded', false).order('entity_name'),
    admin.from('lp_onboarding_items').select('id, lp_entity_id, kind, status, document_id, submitted_at, reviewed_at, expires_on, note').eq('fund_id', fundId),
    admin.from('funds').select('name').eq('id', fundId).maybeSingle(),
  ])
  if (!fs?.lp_portal_enabled) return fail(400, 'Turn on the LP portal before requesting documents — LPs upload through it.')

  const kinds = fs?.lp_onboarding_kinds == null ? DEFAULT_ONBOARDING_KINDS : normalizeKinds(fs.lp_onboarding_kinds)
  const closings = await loadClosingsByEntity(admin, ((entities ?? []) as any[]).map(e => e.id), lp.scope.vehicleNames)
  let list: OnboardingEntity[] = ((entities ?? []) as any[]).filter(e => lpVisible(lp.entityIds, e.id)).map(e => ({
    id: e.id, name: e.entity_name, investorId: e.investor_id, investorName: e.lp_investors?.name ?? '',
    closing: closings.get(e.id) ?? null,
  }))
  if (Array.isArray(body.lp_entity_ids)) {
    const wanted = new Set(body.lp_entity_ids.filter((x: unknown): x is string => typeof x === 'string'))
    list = list.filter(e => wanted.has(e.id))
  }
  const rows = buildOnboardingMatrix(list, kinds, (items ?? []) as OnboardingItemRow[])
    .filter(r => r.outstanding > 0)
    // Only what the LP can act on: not the uploads already waiting on the fund.
    .map(r => ({ ...r, items: r.items.filter(i => kinds.includes(i.kind) && (i.status === 'outstanding' || i.status === 'rejected' || i.expired)) }))
    .filter(r => r.items.length > 0)
  if (rows.length === 0) return fail(400, 'Nothing is outstanding for the selected entities.')

  const investorIds = Array.from(new Set(rows.map(r => r.investorId)))
  const groups = await resolveLpRecipients(admin, fundId, investorIds)
  const reachable = new Set(groups.flatMap(g => g.investorIds))
  // An investor with no portal account can still be asked, at the relationship contact on their
  // record — no Cc, and the email says the portal is where to upload once they have access.
  const { data: contacts } = await admin.from('lp_investors').select('id, name, contact_email').eq('fund_id', fundId).in('id', investorIds.filter(id => !reachable.has(id)))
  const fallback = ((contacts ?? []) as { id: string; name: string; contact_email: string | null }[]).filter(c => !!c.contact_email)
  for (const c of fallback) reachable.add(c.id)
  const unreachable = rows.filter(r => !reachable.has(r.investorId)).map(r => `${r.investorName || r.name}`)
  if (groups.length === 0 && fallback.length === 0) {
    return fail(400, 'None of these LPs have portal accounts or a contact email yet. Invite them from LP Portal → Access, or add a contact on the entity profile.')
  }

  const fundName = (fund?.name as string | undefined) || 'Your fund'
  const link = `${siteUrl()}/portal/onboarding`
  const subject = `${fundName}: documents needed to complete your onboarding`

  // The body per recipient: their entities and what each still owes.
  function bodyFor(investorIdsOfGroup: string[]): { text: string; facts: { label: string; value: string }[] } {
    const mine = rows.filter(r => investorIdsOfGroup.includes(r.investorId))
    const facts = mine.flatMap(r => [
      ...(r.closing ? [{ label: r.name, value: `Needed ${closingPhrase(r.closing, r.daysToClose)}` }] : []),
      ...r.items.map(i => ({
        label: r.name,
        value: i.status === 'rejected' ? `${i.label} — sent back${i.note ? `: ${i.note}` : ''}` : i.expired ? `${i.label} — expired, please send a current one` : i.label,
      })),
    ])
    const intro = message || `To complete your onboarding with ${fundName}, please upload the following through your investor portal. Each item can be uploaded as a PDF or a photo.`
    return { text: intro, facts }
  }

  if (body.preview === true) {
    return done({
      preview: true, subject,
      recipients: [
        ...groups.map(g => ({ to: g.primaryEmail, name: g.primaryName, cc: g.ccEmails, items: bodyFor(g.investorIds).facts.map(f => `${f.label}: ${f.value}`), viaContact: false })),
        ...fallback.map(c => ({ to: c.contact_email!, name: c.name, cc: [] as string[], items: bodyFor([c.id]).facts.map(f => `${f.label}: ${f.value}`), viaContact: true })),
      ],
      unreachable,
    })
  }

  const config = await getOutboundConfig(admin, fundId)
  if (!config) return fail(400, 'No outbound email provider is configured for this fund.')

  const summary = { sent: 0, failures: [] as string[], unreachable }
  await runPool(groups, 3, async g => {
    const { text, facts } = bodyFor(g.investorIds)
    const html = buildLpEmailHtml({ fundName, itemTitle: 'Documents needed', message: text, facts, link, linkLabel: 'Upload in your portal' })
    const common = { fundId, kind: 'onboarding_request' as const, toEmail: g.primaryEmail, ccEmails: g.ccEmails, subject, provider: config.provider, sentBy: who.userId }
    try {
      const sent = await sendOutboundEmail(config, { to: g.primaryEmail, cc: g.ccEmails.length ? g.ccEmails.join(', ') : undefined, subject, html })
      summary.sent += 1
      for (const investorId of g.investorIds) await logDelivery(admin, { ...common, lpInvestorId: investorId, providerMessageId: sent?.id ?? null })
    } catch (e) {
      const msg = (e as Error)?.message ?? 'send failed'
      summary.failures.push(g.primaryEmail)
      for (const investorId of g.investorIds) await logDelivery(admin, { ...common, lpInvestorId: investorId, status: 'failed', error: msg })
    }
  })

  // The contacts without a portal account, one email each, logged against their investor.
  await runPool(fallback, 3, async c => {
    const { text, facts } = bodyFor([c.id])
    const html = buildLpEmailHtml({ fundName, itemTitle: 'Documents needed', message: `${text}\n\nYou will be invited to the investor portal to upload these; if you already have access, use the link below.`, facts, link, linkLabel: 'Open the investor portal' })
    const common = { fundId, kind: 'onboarding_request' as const, lpInvestorId: c.id, toEmail: c.contact_email!, subject, provider: config.provider, sentBy: who.userId }
    try {
      const sent = await sendOutboundEmail(config, { to: c.contact_email!, subject, html })
      summary.sent += 1
      await logDelivery(admin, { ...common, providerMessageId: sent?.id ?? null })
    } catch (e) {
      summary.failures.push(c.contact_email!)
      await logDelivery(admin, { ...common, status: 'failed', error: (e as Error)?.message ?? 'send failed' })
    }
  })

  return done({ ok: true, ...summary, viaContact: fallback.length, statusLabels: ONBOARDING_STATUS_LABEL })
}
