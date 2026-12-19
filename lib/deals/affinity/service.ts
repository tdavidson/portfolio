// The Affinity write-back: propose what a screened deal writes to the fund's Affinity, and post it
// once a team member approves (or at once, when the fund turns on auto-post).
//
// It posts with the Affinity key of the team member the deal belongs to, so the note and entry are
// theirs; when they have not connected Affinity, with the key of the fund's chosen writer, and a
// new entry then names the owner in the owner field. On an entry that already exists it only adds
// the note and the mapped field values: status, stage and owners are never changed.

import type { SupabaseClient } from '@supabase/supabase-js'
import { AffinityClient, AffinityError, type AffinityField } from '@/lib/affinity/client'
import { getAffinityKey } from '@/lib/affinity/credentials'
import { dbFail, done, fail, type Outcome } from '@/lib/service-outcome'
import {
  DEFAULT_WRITE_SETTINGS, buildWritePlan, cleanWriteSettings, resolveFieldValue, settingsRow,
  type WritePlan, type WriteSettings,
} from './plan'

type Db = SupabaseClient

export async function loadWriteSettings(admin: Db, fundId: string): Promise<WriteSettings> {
  const { data } = await (admin as any).from('affinity_write_settings').select('*').eq('fund_id', fundId).maybeSingle()
  return data ? cleanWriteSettings(data) : { ...DEFAULT_WRITE_SETTINGS }
}

async function isMember(admin: Db, fundId: string, userId: string): Promise<boolean> {
  const { data } = await (admin as any).from('fund_members').select('user_id').eq('fund_id', fundId).eq('user_id', userId).maybeSingle()
  return !!data
}

/** Save the settings (admins). Fields not given keep their stored value. */
export async function saveWriteSettings(admin: Db, fundId: string, userId: string, input: Record<string, unknown>): Promise<Outcome<{ settings: WriteSettings }>> {
  const current = await loadWriteSettings(admin, fundId)
  const merged = cleanWriteSettings({ ...settingsRow(current), ...input })
  if (merged.enabled && !merged.listId) return fail(400, 'Choose the Affinity list deals go on (its id) before turning write-back on.')
  if (merged.writerUserId && !(await isMember(admin, fundId, merged.writerUserId))) return fail(400, 'The writer must be a member of this fund.')
  const { error } = await (admin as any).from('affinity_write_settings').upsert({
    fund_id: fundId, ...settingsRow(merged), updated_by: userId, updated_at: new Date().toISOString(),
  }, { onConflict: 'fund_id' })
  if (error) return dbFail(error, 'affinity-write-settings')
  return done({ settings: merged })
}

/** Where a deal came from, for the status a new entry gets. */
async function sourceKeyFor(admin: Db, emailId: string | null): Promise<string> {
  if (!emailId) return 'default'
  const { data } = await (admin as any).from('inbound_emails').select('raw_payload, routing_reasoning').eq('id', emailId).maybeSingle()
  const e = data as any
  const sourceId = e?.raw_payload?.Intake?.sourceId
  if (typeof sourceId === 'string') return `intake:${sourceId}`
  const why = String(e?.routing_reasoning ?? '')
  if (why.startsWith('Manual entry')) return 'manual'
  if (why.startsWith('Public submission form')) return 'form'
  return 'email'
}

export interface AffinityWrite {
  id: string
  dealId: string
  screenId: string | null
  status: string
  plan: WritePlan
  asUserId: string | null
  result: Record<string, unknown> | null
  error: string | null
  decidedBy: string | null
  decidedAt: string | null
  postedAt: string | null
  createdAt: string
}

const toWrite = (r: any): AffinityWrite => ({
  id: r.id, dealId: r.deal_id, screenId: r.screen_id ?? null, status: r.status, plan: r.plan, asUserId: r.as_user_id ?? null,
  result: r.result ?? null, error: r.error ?? null, decidedBy: r.decided_by ?? null, decidedAt: r.decided_at ?? null,
  postedAt: r.posted_at ?? null, createdAt: r.created_at,
})

/**
 * After a screen: propose its write, and post it when the fund has auto-post on. Quiet when
 * write-back is off; never throws, so a screen is saved whatever Affinity does.
 */
export async function proposeAffinityWrite(admin: Db, fundId: string, dealId: string, screenId: string): Promise<Outcome<{ write: AffinityWrite } | { skipped: string }>> {
  try {
    const db = admin as any
    const settings = await loadWriteSettings(admin, fundId)
    if (!settings.enabled) return done({ skipped: 'Affinity write-back is off.' })
    const [{ data: deal }, { data: screen }] = await Promise.all([
      db.from('inbound_deals').select('id, email_id, company_name, company_domain, company_url, owner_user_id').eq('id', dealId).eq('fund_id', fundId).maybeSingle(),
      db.from('deal_screens').select('verdict, summary, fields, affinity, created_at').eq('id', screenId).eq('fund_id', fundId).maybeSingle(),
    ])
    if (!deal || !screen) return fail(404, 'Not found')
    const built = buildWritePlan({
      settings, deal, screen: screen as any, sourceKey: await sourceKeyFor(admin, (deal as any).email_id ?? null),
      date: String((screen as any).created_at ?? new Date().toISOString()).slice(0, 10),
    })
    if (!built.ok) return done({ skipped: built.reason })
    // A rescreen replaces a write still waiting for approval; posted ones stay as history.
    await db.from('affinity_writes').update({ status: 'rejected', error: 'Replaced by a newer screen.' })
      .eq('fund_id', fundId).eq('deal_id', dealId).eq('status', 'proposed')
    const { data: row, error } = await db.from('affinity_writes').insert({
      fund_id: fundId, deal_id: dealId, screen_id: screenId, status: 'proposed', plan: built.plan,
    }).select('*').single()
    if (error || !row) return dbFail(error, 'affinity-write-propose')
    if (settings.autoPost) return postAffinityWrite(admin, fundId, (row as any).id, null)
    return done({ write: toWrite(row) })
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : 'Could not propose the Affinity write.')
  }
}

export async function listAffinityWrites(admin: Db, fundId: string, filter: { dealId?: string; status?: string; limit?: number } = {}): Promise<AffinityWrite[]> {
  let q = (admin as any).from('affinity_writes').select('*').eq('fund_id', fundId)
  if (filter.dealId) q = q.eq('deal_id', filter.dealId)
  if (filter.status) q = q.eq('status', filter.status)
  const { data } = await q.order('created_at', { ascending: false }).limit(Math.min(filter.limit ?? 50, 200))
  return ((data as any[]) ?? []).map(toWrite)
}

export async function rejectAffinityWrite(admin: Db, fundId: string, writeId: string, userId: string): Promise<Outcome<{ write: AffinityWrite }>> {
  const { data, error } = await (admin as any).from('affinity_writes')
    .update({ status: 'rejected', decided_by: userId, decided_at: new Date().toISOString() })
    .eq('id', writeId).eq('fund_id', fundId).in('status', ['proposed', 'failed']).select('*').maybeSingle()
  if (error) return dbFail(error, 'affinity-write-reject')
  if (!data) return fail(409, 'Only a write waiting for approval, or one that failed, can be rejected.')
  return done({ write: toWrite(data) })
}

/** The key to post with: the deal owner's, else the fund's writer's. */
async function keyFor(admin: Db, settings: WriteSettings, ownerUserId: string | null): Promise<{ key: string; userId: string } | null> {
  if (ownerUserId) {
    const k = await getAffinityKey(admin, ownerUserId)
    if (k) return { key: k, userId: ownerUserId }
  }
  if (settings.writerUserId) {
    const k = await getAffinityKey(admin, settings.writerUserId)
    if (k) return { key: k, userId: settings.writerUserId }
  }
  return null
}

async function emailOf(admin: Db, userId: string): Promise<string | null> {
  try {
    const { data } = await (admin as any).auth.admin.getUserById(userId)
    return data?.user?.email ?? null
  } catch {
    return null
  }
}

/**
 * Post an approved (or auto-posted, or retried) write. `userId` is who approved it; null for
 * auto-post. Claims the row first, so two approvals never post twice.
 */
export async function postAffinityWrite(admin: Db, fundId: string, writeId: string, userId: string | null): Promise<Outcome<{ write: AffinityWrite }>> {
  const db = admin as any
  const now = new Date().toISOString()
  const { data: claimed, error: claimErr } = await db.from('affinity_writes')
    .update({ status: 'posting', error: null, ...(userId ? { decided_by: userId, decided_at: now } : {}) })
    .eq('id', writeId).eq('fund_id', fundId).in('status', ['proposed', 'failed', 'skipped']).select('*').maybeSingle()
  if (claimErr) return dbFail(claimErr, 'affinity-write-claim')
  if (!claimed) return fail(409, 'This write was already posted, rejected or is posting now.')
  const plan = (claimed as any).plan as WritePlan
  const settings = await loadWriteSettings(admin, fundId)

  const finish = async (patch: Record<string, unknown>) => {
    const { data } = await db.from('affinity_writes').update(patch).eq('id', writeId).eq('fund_id', fundId).select('*').single()
    return toWrite(data)
  }

  const key = await keyFor(admin, settings, plan.ownerUserId)
  if (!key) {
    const write = await finish({ status: 'failed', error: 'Neither the deal owner nor the fund\'s Affinity writer has connected Affinity (Settings → Affinity).' })
    return done({ write })
  }
  const client = new AffinityClient(key.key)
  const result: Record<string, unknown> = {}
  try {
    // 1. The company: by domain, else by exact name.
    const orgs = await client.searchOrganizations(plan.company.domain || plan.company.name)
    const byDomain = plan.company.domain
      ? orgs.find(o => [o.domain, ...(o.domains ?? [])].some(d => (d ?? '').toLowerCase() === plan.company.domain))
      : undefined
    let org = byDomain ?? orgs.find(o => o.name.trim().toLowerCase() === plan.company.name.toLowerCase())
    if (!org && !plan.createEntry) {
      return done({ write: await finish({ status: 'skipped', as_user_id: key.userId, error: 'Not in Affinity, and creating entries is off.' }) })
    }
    if (!org) {
      org = await client.createOrganization({ name: plan.company.name, domain: plan.company.domain })
      result.createdOrganization = true
    }
    result.organizationId = org.id

    // 2. Its entry on the deal list.
    const detail = await client.getOrganizationWithEntries(org.id)
    let entry = (detail.list_entries ?? []).find(e => e.list_id === plan.listId)
    if (!entry && !plan.createEntry) {
      return done({ write: await finish({ status: 'skipped', as_user_id: key.userId, result, error: 'Not on the deal list, and creating entries is off.' }) })
    }
    let fields: AffinityField[] | null = null
    const fieldsOf = async () => (fields ??= await client.listFields(plan.listId))
    const fieldValues: Array<{ fieldId: number; id: number }> = []

    if (!entry) {
      entry = await client.createListEntry(plan.listId, org.id)
      result.createdEntry = true
      // Status and owner only on an entry made here.
      if (plan.status) {
        const f = (await fieldsOf()).find(x => x.id === plan.status!.fieldId)
        const v = f ? resolveFieldValue(f, plan.status.value) : null
        if (v != null) fieldValues.push({ fieldId: plan.status.fieldId, id: (await client.createFieldValue({ fieldId: plan.status.fieldId, entityId: org.id, listEntryId: entry.id, value: v })).id })
        else result.statusNotSet = `No option "${plan.status.value}" on the status field.`
      }
      if (plan.owner) {
        const email = await emailOf(admin, plan.owner.userId)
        const person = email ? (await client.searchPersons(email)).find(p => p.type === 1) : undefined
        if (person) fieldValues.push({ fieldId: plan.owner.fieldId, id: (await client.createFieldValue({ fieldId: plan.owner.fieldId, entityId: org.id, listEntryId: entry.id, value: person.id })).id })
        else result.ownerNotSet = 'The owner is not a team member in Affinity.'
      }
    }
    result.listEntryId = entry.id

    // 3. The note.
    if (plan.note) {
      const note = await client.createNote({ organizationIds: [org.id], content: plan.note.html })
      result.noteId = note.id
    }

    // 4. Mapped field values, added beside what is there; a value already set is left alone.
    if (plan.fields.length) {
      const existing = await client.listFieldValues(entry.id)
      const unmatched: string[] = []
      for (const fv of plan.fields) {
        const f = (await fieldsOf()).find(x => x.id === fv.fieldId)
        if (!f) { unmatched.push(`${fv.key}: no field ${fv.fieldId} on the list`); continue }
        const v = resolveFieldValue(f, fv.value)
        if (v == null) { unmatched.push(`${fv.key}: no option "${fv.value}"`); continue }
        const already = existing.some(e => e.field_id === fv.fieldId && (e.value === v || (typeof e.value === 'object' && e.value && ((e.value as any).id === v || (e.value as any).text === v))))
        if (already) continue
        if (!f.allows_multiple && existing.some(e => e.field_id === fv.fieldId)) { unmatched.push(`${fv.key}: the field already has a value`); continue }
        fieldValues.push({ fieldId: fv.fieldId, id: (await client.createFieldValue({ fieldId: fv.fieldId, entityId: org.id, listEntryId: entry.id, value: v })).id })
      }
      if (unmatched.length) result.notWritten = unmatched
    }
    result.fieldValues = fieldValues

    return done({ write: await finish({ status: 'posted', as_user_id: key.userId, result, posted_at: new Date().toISOString(), error: null }) })
  } catch (err) {
    const message = err instanceof AffinityError || err instanceof Error ? err.message : 'Affinity could not be reached.'
    return done({ write: await finish({ status: 'failed', as_user_id: key.userId, result, error: message.slice(0, 500) }) })
  }
}

/** The list's fields (ids, names, options), read with the caller's own key, for setting up the map. */
export async function affinityListFields(admin: Db, userId: string, listId: number): Promise<Outcome<{ fields: Array<{ id: number; name: string; valueType: number; allowsMultiple: boolean; options: string[] }> }>> {
  const key = await getAffinityKey(admin, userId)
  if (!key) return fail(400, 'Connect your own Affinity key in Settings → Affinity first.')
  try {
    const fields = await new AffinityClient(key).listFields(listId)
    return done({ fields: fields.map(f => ({ id: f.id, name: f.name, valueType: f.value_type, allowsMultiple: f.allows_multiple, options: (f.dropdown_options ?? []).map(o => o.text) })) })
  } catch (err) {
    return fail(502, err instanceof Error ? err.message : 'Affinity could not be reached.')
  }
}
