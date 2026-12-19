// Intake webhook sources: a signed URL per source that another tool posts deals to, and what
// happens to each post. A post becomes a synthetic inbound email (as the submission form's does), so
// it runs through the same pipeline as a forwarded pitch: the deal analysis, the fund's screening
// skill, and later the CRM write-back. The payload in full is attached to it as the source's report,
// so an analysis the source sent is read by the screen like a deck.
//
// The Settings page, the public route and the agent tools all call these.

import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { fundHasAIKey } from '@/lib/ai/keyless'
import { getFeatureProvider } from '@/lib/ai/feature-provider'
import { hashSubmissionToken } from '@/lib/deals/submission-token'
import { EMAIL_RE, safeWebUrl } from '@/lib/deals/submission-validation'
import { queueDealScreen, resolveDealOwner } from '@/lib/deals/screening/service'
import { extractAttachmentText, type PostmarkPayload } from '@/lib/parsing/extractAttachmentText'
import { checkFundMember } from '@/lib/pipeline/checkFundMember'
import type { PostmarkPayload as PipelinePayload } from '@/lib/pipeline/processEmail'
import { dbFail, done, fail, type Outcome } from '@/lib/service-outcome'
import {
  cleanFieldMap, excludedKeys, fieldMapRow, mapPayload, payloadKeys, payloadToMarkdown, stripExcluded,
  type FieldMap, type MappedDeal,
} from './mapping'

type Db = SupabaseClient

export interface IntakeSource {
  id: string
  name: string
  fieldMap: FieldMap
  /** Top-level keys of a post dropped before anything is stored or screened. */
  exclude: string[]
  defaultOwnerId: string | null
  active: boolean
  lastReceivedAt: string | null
  createdAt: string
}

function toSource(r: any): IntakeSource {
  return {
    id: r.id, name: r.name, fieldMap: cleanFieldMap(r.field_map), exclude: excludedKeys(r.field_map), defaultOwnerId: r.default_owner_id ?? null,
    active: !!r.active, lastReceivedAt: r.last_received_at ?? null, createdAt: r.created_at,
  }
}

const newToken = () => crypto.randomBytes(24).toString('base64url')

/** The URL a source posts to, from the deployment's public origin. */
export function intakeUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/api/public/intake/${token}`
}

export async function listIntakeSources(admin: Db, fundId: string): Promise<IntakeSource[]> {
  const { data } = await (admin as any).from('deal_intake_sources').select('*').eq('fund_id', fundId).order('created_at')
  return ((data as any[]) ?? []).map(toSource)
}

export async function recentIntakeEvents(admin: Db, fundId: string, sourceId: string, limit = 20) {
  const { data } = await (admin as any).from('deal_intake_events')
    .select('id, status, error, company_name, deal_id, external_id, received_at')
    .eq('fund_id', fundId).eq('source_id', sourceId).order('received_at', { ascending: false }).limit(limit)
  return (data as any[]) ?? []
}

/** The keys of the source's latest stored post, to map fields from (names only, no values). */
export async function lastPostKeys(admin: Db, fundId: string, sourceId: string): Promise<string[]> {
  const db = admin as any
  const { data: ev } = await db.from('deal_intake_events').select('email_id')
    .eq('fund_id', fundId).eq('source_id', sourceId).not('email_id', 'is', null)
    .order('received_at', { ascending: false }).limit(1).maybeSingle()
  const emailId = (ev as any)?.email_id
  if (!emailId) return []
  const { data: email } = await db.from('inbound_emails').select('raw_payload').eq('id', emailId).eq('fund_id', fundId).maybeSingle()
  const keys = (email as any)?.raw_payload?.Intake?.keys
  return Array.isArray(keys) ? keys.filter((k: unknown): k is string => typeof k === 'string') : []
}

async function checkOwner(admin: Db, fundId: string, ownerId: string | null): Promise<Outcome<null>> {
  if (!ownerId) return done(null)
  const { data } = await (admin as any).from('fund_members').select('user_id').eq('fund_id', fundId).eq('user_id', ownerId).maybeSingle()
  return data ? done(null) : fail(400, 'The default owner must be a member of this fund.')
}

/** Make a source. The token is returned this once; only its hash is kept. */
export async function createIntakeSource(
  admin: Db, ctx: { fundId: string; userId: string },
  input: { name: string; fieldMap?: unknown; exclude?: unknown; defaultOwnerId?: string | null },
): Promise<Outcome<{ source: IntakeSource; token: string }>> {
  const name = (input.name ?? '').trim().slice(0, 80)
  if (!name) return fail(400, 'Name the source (for example, "Report webhook" or "Intake form").')
  const owner = await checkOwner(admin, ctx.fundId, input.defaultOwnerId ?? null)
  if (!owner.ok) return owner
  const token = newToken()
  const { data, error } = await (admin as any).from('deal_intake_sources').insert({
    fund_id: ctx.fundId, name, token_hash: hashSubmissionToken(token), field_map: fieldMapRow(input.fieldMap, input.exclude),
    default_owner_id: input.defaultOwnerId ?? null, active: true, created_by: ctx.userId,
  }).select('*').single()
  if (error || !data) return dbFail(error, 'intake-source-create')
  return done({ source: toSource(data), token })
}

/** Rename, remap, switch on or off, or change the default owner. */
export async function updateIntakeSource(
  admin: Db, fundId: string, sourceId: string,
  input: { name?: string; fieldMap?: unknown; exclude?: unknown; defaultOwnerId?: string | null; active?: boolean },
): Promise<Outcome<{ source: IntakeSource }>> {
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (typeof input.name === 'string') {
    const name = input.name.trim().slice(0, 80)
    if (!name) return fail(400, 'The name cannot be empty.')
    patch.name = name
  }
  if (input.fieldMap !== undefined || input.exclude !== undefined) {
    // Either half alone keeps the other as stored.
    const { data: cur } = await (admin as any).from('deal_intake_sources').select('field_map').eq('id', sourceId).eq('fund_id', fundId).maybeSingle()
    patch.field_map = fieldMapRow(
      input.fieldMap !== undefined ? input.fieldMap : (cur as any)?.field_map,
      input.exclude !== undefined ? input.exclude : excludedKeys((cur as any)?.field_map),
    )
  }
  if (input.defaultOwnerId !== undefined) {
    const owner = await checkOwner(admin, fundId, input.defaultOwnerId)
    if (!owner.ok) return owner
    patch.default_owner_id = input.defaultOwnerId
  }
  if (typeof input.active === 'boolean') patch.active = input.active
  const { data, error } = await (admin as any).from('deal_intake_sources').update(patch)
    .eq('id', sourceId).eq('fund_id', fundId).select('*').maybeSingle()
  if (error) return dbFail(error, 'intake-source-update')
  if (!data) return fail(404, 'Not found')
  return done({ source: toSource(data) })
}

/** A new URL for the source; the old one stops working at once. */
export async function rotateIntakeToken(admin: Db, fundId: string, sourceId: string): Promise<Outcome<{ token: string }>> {
  const token = newToken()
  const { data, error } = await (admin as any).from('deal_intake_sources')
    .update({ token_hash: hashSubmissionToken(token), updated_at: new Date().toISOString() })
    .eq('id', sourceId).eq('fund_id', fundId).select('id').maybeSingle()
  if (error) return dbFail(error, 'intake-source-rotate')
  if (!data) return fail(404, 'Not found')
  return done({ token })
}

export async function deleteIntakeSource(admin: Db, fundId: string, sourceId: string): Promise<Outcome<{ deleted: true }>> {
  const { error } = await (admin as any).from('deal_intake_sources').delete().eq('id', sourceId).eq('fund_id', fundId)
  if (error) return dbFail(error, 'intake-source-delete')
  return done({ deleted: true })
}

// ── Receiving a post ───────────────────────────────────────────────────────

export interface ReceivedIntake {
  eventId: string
  fundId: string
  sourceId: string
  emailId: string
  duplicate?: false
}

/**
 * Take one post: record it, and store it as an inbound email with the payload as the report. Fast,
 * so the sender gets its answer at once; `processIntakeEvent` makes the deal afterwards.
 */
export async function receiveIntake(
  admin: Db, token: string, payload: Record<string, unknown>,
): Promise<Outcome<ReceivedIntake | { duplicate: true; dealId: string | null }>> {
  const db = admin as any
  const { data: row } = await db.from('deal_intake_sources').select('*').eq('token_hash', hashSubmissionToken(token)).maybeSingle()
  if (!row || !row.active) return fail(404, 'This intake URL is not active.')
  const source = toSource(row)
  const fundId = row.fund_id as string
  const keys = payloadKeys(payload)
  // Left-out keys go before anything is stored, mapped or screened.
  payload = stripExcluded(payload, source.exclude)
  const mapped = mapPayload(payload, source.fieldMap)
  const now = new Date().toISOString()
  await db.from('deal_intake_sources').update({ last_received_at: now }).eq('id', source.id)

  const externalId = mapped.external_id ? `${mapped.external_id}`.slice(0, 200) : null
  if (externalId) {
    const { data: seen } = await db.from('deal_intake_events').select('id, deal_id, status')
      .eq('source_id', source.id).eq('external_id', externalId).neq('status', 'failed').limit(1).maybeSingle()
    if (seen) return done({ duplicate: true, dealId: (seen as any).deal_id ?? null })
  }

  const { data: event, error: evErr } = await db.from('deal_intake_events').insert({
    fund_id: fundId, source_id: source.id, external_id: externalId, status: 'received',
    company_name: mapped.company_name || null, received_at: now,
  }).select('id').single()
  // A retry racing the first post hits the unique index: the same deal, not a second one.
  if (evErr || !event) {
    if (externalId) return done({ duplicate: true, dealId: null })
    return dbFail(evErr, 'intake-event')
  }
  const eventId = (event as any).id as string

  const email = await storeAsEmail(admin, fundId, source, mapped, payload, keys)
  if (!email.ok) {
    await db.from('deal_intake_events').update({ status: 'failed', error: email.error }).eq('id', eventId)
    return email
  }
  await db.from('deal_intake_events').update({ email_id: email.value.emailId }).eq('id', eventId)
  return done({ eventId, fundId, sourceId: source.id, emailId: email.value.emailId })
}

function composeBody(m: MappedDeal): string {
  return ([
    m.founder_name || m.founder_email ? `Founder: ${m.founder_name}${m.founder_email ? ` <${m.founder_email}>` : ''}`.trim() : null,
    m.company_url ? `Website: ${m.company_url}` : null,
    m.referrer_name ? `Referrer: ${m.referrer_name}${m.referrer_email ? ` <${m.referrer_email}>` : ''}` : null,
    '',
    m.pitch || null,
  ].filter(v => v !== null) as string[]).join('\n').trim()
}

async function storeAsEmail(admin: Db, fundId: string, source: IntakeSource, m: MappedDeal, payload: Record<string, unknown>, keys: string[]): Promise<Outcome<{ emailId: string }>> {
  const db = admin as any
  const founderEmail = EMAIL_RE.test(m.founder_email) ? m.founder_email.toLowerCase() : ''
  const subject = `${source.name}: ${m.company_name || 'new deal'}`.slice(0, 300)
  const report = payloadToMarkdown(payload, `${source.name} report${m.company_name ? `: ${m.company_name}` : ''}`)
  const reportBytes = Buffer.from(report, 'utf8')
  const reportName = 'source-report.txt'
  const base = {
    From: founderEmail || 'intake@hemrock.local',
    To: 'intake@hemrock.local',
    FromFull: { Email: founderEmail || 'intake@hemrock.local', Name: m.founder_name || source.name },
    Subject: subject,
    TextBody: composeBody(m) || `A deal from ${source.name}. The full report is attached.`,
    HtmlBody: '',
    MessageID: `<intake-${crypto.randomUUID()}@hemrock.local>`,
    // The fields read from the post, for making the deal without a model and for its owner, and the
    // post's keys (names only, left-out ones included) to pick fields from in Settings.
    Intake: { sourceId: source.id, deal: m, keys },
  }
  const { data: emailRow, error } = await db.from('inbound_emails').insert({
    fund_id: fundId,
    from_address: base.From,
    subject,
    received_at: new Date().toISOString(),
    raw_payload: { ...base, Attachments: [] },
    processing_status: 'processing',
    attachments_count: 1,
    routing_label: 'deals',
    routing_confidence: 1.0,
    routing_reasoning: `Intake webhook: ${source.name} (bypassed classifier)`,
    routing_secondary_label: null,
    routed_to: 'deals',
  }).select('id').single()
  if (error || !emailRow) return dbFail(error, 'intake-email')
  const emailId = (emailRow as any).id as string

  // The report is stored like any attachment, so the deal page, re-runs and the screen read it.
  const storagePath = `${emailId}/0_${reportName}`
  const { error: upErr } = await db.storage.from('email-attachments').upload(storagePath, reportBytes, { contentType: 'text/plain', upsert: true })
  const attachment = upErr
    ? { Name: reportName, ContentType: 'text/plain', ContentLength: reportBytes.length, Content: reportBytes.toString('base64') }
    : { Name: reportName, ContentType: 'text/plain', ContentLength: reportBytes.length, StoragePath: storagePath }
  await db.from('inbound_emails').update({ raw_payload: { ...base, Attachments: [attachment] } }).eq('id', emailId)
  return done({ emailId })
}

/** The team member a post names (by email), else the source's default owner. */
async function ownerFor(admin: Db, fundId: string, source: { default_owner_id: string | null }, ownerEmail: string): Promise<string | null> {
  if (ownerEmail && EMAIL_RE.test(ownerEmail)) {
    const member = await checkFundMember(admin as any, fundId, ownerEmail.toLowerCase())
    if (member?.user_id) return member.user_id
  }
  return source.default_owner_id ?? null
}

/**
 * Make the deal from a received post: through the deal analysis when the fund has an AI key, else
 * from the mapped fields as they are (an assistant can analyse and screen it over MCP). Either way
 * the deal gets its owner and is queued for the fund's screen.
 */
export async function processIntakeEvent(admin: Db, received: ReceivedIntake): Promise<Outcome<{ dealId: string | null }>> {
  const db = admin as any
  const { fundId, emailId, eventId } = received
  const finish = async (status: 'created' | 'failed', patch: Record<string, unknown>) => {
    await db.from('deal_intake_events').update({ status, ...patch }).eq('id', eventId)
  }
  try {
    const { data: source } = await db.from('deal_intake_sources').select('*').eq('id', received.sourceId).maybeSingle()
    const { data: email } = await db.from('inbound_emails').select('raw_payload').eq('id', emailId).maybeSingle()
    const payload = (email as any)?.raw_payload as (PipelinePayload & { Subject?: string }) | null
    if (!source || !payload) throw new Error('The post could not be read back.')
    const mapped = ((payload as any).Intake?.deal ?? {}) as Partial<MappedDeal>
    const mappedOwner = await ownerFor(admin, fundId, source as any, mapped.owner_email ?? '')

    let dealId: string | null = null
    if (await fundHasAIKey(admin, fundId)) {
      const { processDeal } = await import('@/lib/pipeline/processDeal')
      const { hydrateAttachments } = await import('@/lib/parsing/extractAttachmentText')
      const hydrated = (await hydrateAttachments(payload as PostmarkPayload)) as PipelinePayload
      const extracted = await extractAttachmentText(hydrated)
      const { provider, model, providerType } = await getFeatureProvider(admin as any, fundId, 'deal_analysis')
      const result = await processDeal({ supabase: admin as any, emailId, fundId, payload: hydrated, extracted, provider, providerType, model, ownerUserId: mappedOwner })
      dealId = result.dealId
    } else {
      dealId = await insertUnanalysed(admin, fundId, emailId, source as any, mappedOwner)
    }
    await db.from('inbound_emails').update({ processing_status: dealId ? 'success' : 'failed', ...(dealId ? {} : { processing_error: 'No deal was created.' }) }).eq('id', emailId)
    await finish(dealId ? 'created' : 'failed', { deal_id: dealId, ...(dealId ? {} : { error: 'No deal was created.' }) })
    return done({ dealId })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'The deal could not be made.'
    await db.from('inbound_emails').update({ processing_status: 'failed', processing_error: msg }).eq('id', emailId)
    await finish('failed', { error: msg.slice(0, 1000) })
    return fail(500, msg)
  }
}

async function insertUnanalysed(admin: Db, fundId: string, emailId: string, source: { name: string }, ownerId: string | null): Promise<string | null> {
  const db = admin as any
  const { data: email } = await db.from('inbound_emails').select('raw_payload').eq('id', emailId).maybeSingle()
  const m = ((email as any)?.raw_payload?.Intake?.deal ?? {}) as Partial<MappedDeal>
  const { data: settings } = await db.from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle()
  const vehicleId = ((settings as any)?.deals_default_vehicle_id as string | null) ?? null
  const url = m.company_url ? safeWebUrl(m.company_url.startsWith('http') ? m.company_url : `https://${m.company_url}`) : null
  const { data: deal, error } = await db.from('inbound_deals').insert({
    ...(vehicleId ? { vehicle_id: vehicleId } : {}),
    email_id: emailId, fund_id: fundId, research_status: 'skipped',
    company_name: m.company_name || null,
    company_url: url || null,
    company_domain: url ? safeHost(url) : null,
    founder_name: m.founder_name || null,
    founder_email: m.founder_email && EMAIL_RE.test(m.founder_email) ? m.founder_email.toLowerCase() : null,
    referrer_name: m.referrer_name || null,
    referrer_email: m.referrer_email && EMAIL_RE.test(m.referrer_email) ? m.referrer_email.toLowerCase() : null,
    company_summary: (m.pitch || `From ${source.name}; see the attached report.`).slice(0, 2000),
    status: 'new',
  }).select('id').single()
  if (error || !deal) return null
  const dealId = (deal as any).id as string
  const owner = await resolveDealOwner(admin, fundId, ownerId)
  if (owner) await db.from('inbound_deals').update({ owner_user_id: owner, assigned_to: owner }).eq('id', dealId).eq('fund_id', fundId)
  await queueDealScreen(admin, fundId, dealId, { door: 'automatic' }).catch(() => null)
  return dealId
}

function safeHost(url: string): string | null {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return null }
}
