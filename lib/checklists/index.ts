// Checklists (docs/spec/checklists.md): a template's items copied onto one record, worked item by
// item by people and their assistants, ticked by automatic checks where the app already knows the
// answer, and approved by a reviewer.
//
// The web routes (/api/checklists) and the checklist tools come through here, so a rule written
// once holds at every door:
//
// - Seeing a checklist needs read on its record's area, and its vehicle in the caller's scope.
//   Working it (ticking, notes, running checks) and reviewing it need write there.
// - Not applicable and flagged need a note saying why.
// - An assistant or script (MCP, API) marks an item done only with evidence attached, or through
//   the item's automatic check passing.
// - The reviewer must not have worked any item, unless nobody else in the fund could review it,
//   and then the record says so. A script's API key never reviews.
// - Open items warn at approval; an item marked required refuses it.

import type { SupabaseClient } from '@supabase/supabase-js'
import { hasAccess, loadAccessContext, type AccessContext } from '@/lib/access/effective'
import { canSeeVehicle, visibleVehicleIds } from '@/lib/access/scope'
import { recordAudit } from '@/lib/audit/events'
import { currentChangeSource } from '@/lib/audit/source'
import { logActivity } from '@/lib/activity'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { runCheck } from './checks'
import { resolveSubject, UUID, type Subject } from './subjects'
import { readTemplate, toTemplate } from './templates'
import {
  ITEM_STATUSES, RECORD_TYPE_META, checklistAccessProblem, countItems, isRecordType, readableRecordTypes, canOnRecordType,
  type Checklist, type ChecklistItem, type DoneVia, type Evidence, type ItemStatus, type RecordType,
} from './types'

export * from './types'

export interface ChecklistActor {
  access: AccessContext
  userId: string | null
  /** How the call came in. A person in the app is `web`; an assistant `mcp`; a script's key `api`. */
  via: 'web' | 'mcp' | 'api'
  /** The call came in on a static API key (a script), not a person or their assistant. */
  byKey?: boolean
}

const LIST_SELECT = 'id, record_type, title, template_id, template_name, template_version, subject_id, vehicle_id, period_end, status, reviewed_by, reviewed_at, review_comment, self_approved, open_at_approval, created_at'
const ITEM_SELECT = 'id, checklist_id, position, item_key, label, control, evidence_expected, how_to, auto_check, required, status, note, evidence, check_result, done_by, done_via, done_at'
const NOTE_MAX = 2000
const EVIDENCE_MAX = 20

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * Where the checklist is worked in the app: its record's own page, with `?checklist=<id>` to open
 * it there. A call or distribution on the vehicle's capital accounts, a close on its periods, a
 * quarter's statements on its statement review, a letter in its editor. Pure.
 */
export function checklistLink(row: { id: string; record_type: string; subject_id?: string | null; vehicle_id?: string | null }): string {
  const q = `?checklist=${row.id}`
  const fund = row.vehicle_id ? `/funds/${row.vehicle_id}` : null
  switch (row.record_type) {
    case 'lp_letter': return row.subject_id ? `/letters/${row.subject_id}${q}` : '/letters'
    case 'period_close': return fund ? `${fund}/periods${q}` : '/funds'
    case 'lp_statements': return fund ? `${fund}/review${q}` : '/funds'
    default: return fund ? `${fund}/capital-accounts${q}` : '/funds'
  }
}

async function vehicleNames(admin: SupabaseClient, fundId: string): Promise<Map<string, string>> {
  const { data } = await (admin as any).from('fund_vehicles').select('id, name').eq('fund_id', fundId)
  return new Map(((data ?? []) as { id: string; name: string }[]).map(v => [v.id, v.name]))
}

function toItem(r: any): ChecklistItem {
  return {
    id: r.id,
    key: r.item_key,
    label: r.label,
    control: r.control ?? '',
    evidenceExpected: r.evidence_expected ?? '',
    howTo: r.how_to ?? '',
    autoCheck: r.auto_check ?? null,
    required: r.required === true,
    status: r.status,
    note: r.note ?? null,
    evidence: (r.evidence ?? []) as Evidence[],
    checkResult: r.check_result ?? null,
    doneBy: r.done_by ?? null,
    doneVia: r.done_via ?? null,
    doneAt: r.done_at ?? null,
  }
}

function toChecklist(r: any, names: Map<string, string>, items: ChecklistItem[] | null, counts: Checklist['counts']): Checklist {
  return {
    id: r.id,
    recordType: r.record_type,
    recordLabel: RECORD_TYPE_META[r.record_type as RecordType]?.label ?? r.record_type,
    title: r.title,
    templateId: r.template_id ?? null,
    templateName: r.template_name,
    templateVersion: r.template_version,
    subjectId: r.subject_id ?? null,
    vehicleId: r.vehicle_id ?? null,
    vehicle: r.vehicle_id ? names.get(r.vehicle_id) ?? null : null,
    periodEnd: r.period_end ?? null,
    status: r.status,
    counts,
    review: r.reviewed_at
      ? { by: r.reviewed_by ?? null, at: r.reviewed_at, comment: r.review_comment ?? null, selfApproved: r.self_approved === true, openAtApproval: r.open_at_approval ?? 0 }
      : null,
    createdAt: r.created_at,
    link: checklistLink(r),
    ...(items ? { items } : {}),
  }
}

/** May this person see this checklist row: read on its area and its vehicle in scope. */
export function visibleTo(access: AccessContext, row: { record_type: string; vehicle_id: string | null }): boolean {
  return isRecordType(row.record_type) && canOnRecordType(access, row.record_type, 'read') && canSeeVehicle(access, row.vehicle_id)
}

async function loadRow(admin: SupabaseClient, access: AccessContext, id: unknown): Promise<Outcome<any>> {
  if (typeof id !== 'string' || !UUID.test(id)) return fail(400, 'Give the checklist\'s id.')
  const { data, error } = await (admin as any).from('checklists').select(LIST_SELECT).eq('fund_id', access.fundId).eq('id', id).maybeSingle()
  if (error) return dbFail(error, 'checklists.load')
  // Not found and not yours read the same.
  if (!data || !visibleTo(access, data)) return fail(404, 'No checklist with that id that you can see.')
  return done(data)
}

async function loadItems(admin: SupabaseClient, fundId: string, checklistIds: string[]): Promise<any[]> {
  if (checklistIds.length === 0) return []
  const { data, error } = await (admin as any).from('checklist_items').select(ITEM_SELECT).eq('fund_id', fundId).in('checklist_id', checklistIds).order('position')
  if (error) throw new Error(error.message)
  return (data ?? []) as any[]
}

async function emailsOf(admin: SupabaseClient, ids: (string | null)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const id of Array.from(new Set(ids.filter((x): x is string => !!x)))) {
    try {
      const { data } = await admin.auth.admin.getUserById(id)
      if (data?.user?.email) out.set(id, data.user.email)
    } catch { /* a missing user reads as no email */ }
  }
  return out
}

/** Checklists this person may see, newest first, without their items. */
export async function listChecklists(
  admin: SupabaseClient,
  actor: Pick<ChecklistActor, 'access'>,
  opts: { recordType?: unknown; status?: unknown; subjectId?: unknown; vehicle?: unknown; periodEnd?: unknown; limit?: unknown } = {},
): Promise<Outcome<Checklist[]>> {
  const { access } = actor
  const denied = checklistAccessProblem(access, { recordType: opts.recordType, need: 'read' })
  if (denied) return fail(403, denied)
  const types = isRecordType(opts.recordType) ? [opts.recordType] : readableRecordTypes(access)
  const limit = Math.min(Math.max(Number(opts.limit) || 50, 1), 200)
  const names = await vehicleNames(admin, access.fundId)

  let q = (admin as any).from('checklists').select(LIST_SELECT).eq('fund_id', access.fundId).in('record_type', types)
  if (opts.status === 'outstanding') q = q.in('status', ['open', 'declined'])
  else if (typeof opts.status === 'string' && opts.status) {
    if (!['open', 'approved', 'declined'].includes(opts.status)) return fail(400, 'status must be outstanding, open, approved or declined.')
    q = q.eq('status', opts.status)
  }
  if (typeof opts.subjectId === 'string' && UUID.test(opts.subjectId)) q = q.eq('subject_id', opts.subjectId)
  const vehicle = str(opts.vehicle)
  if (vehicle) {
    const id = names.has(vehicle) ? vehicle : [...names].find(([, n]) => n.toLowerCase() === vehicle.toLowerCase())?.[0]
    if (!id || !canSeeVehicle(access, id)) return fail(404, `No vehicle "${vehicle}" in your scope.`)
    q = q.eq('vehicle_id', id)
  } else {
    const ids = visibleVehicleIds(access)
    if (ids) {
      if (ids.length === 0) return done([])
      q = q.in('vehicle_id', ids)
    }
  }
  const periodEnd = str(opts.periodEnd)
  if (periodEnd) q = q.eq('period_end', periodEnd)

  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit)
  if (error) return dbFail(error, 'checklists.list')
  const rows = ((data ?? []) as any[]).filter(r => visibleTo(access, r))
  let items: any[]
  try { items = await loadItems(admin, access.fundId, rows.map(r => r.id)) } catch (e) { return dbFail(e as Error, 'checklists.list.items') }
  const byList = new Map<string, any[]>()
  for (const i of items) byList.set(i.checklist_id, [...(byList.get(i.checklist_id) ?? []), i])
  return done(rows.map(r => toChecklist(r, names, null, countItems(byList.get(r.id) ?? []))))
}

/** One checklist with its items. */
export async function readChecklist(admin: SupabaseClient, actor: Pick<ChecklistActor, 'access'>, id: unknown): Promise<Outcome<Checklist>> {
  const { access } = actor
  const denied = checklistAccessProblem(access, { need: 'read' })
  if (denied) return fail(403, denied)
  const row = await loadRow(admin, access, id)
  if (!row.ok) return row
  let raw: any[]
  try { raw = await loadItems(admin, access.fundId, [row.value.id]) } catch (e) { return dbFail(e as Error, 'checklists.read.items') }
  const emails = await emailsOf(admin, [...raw.map(i => i.done_by), row.value.reviewed_by])
  const items = raw.map(r => ({ ...toItem(r), doneByEmail: r.done_by ? emails.get(r.done_by) ?? null : null }))
  const c = toChecklist(row.value, await vehicleNames(admin, access.fundId), items, countItems(items))
  if (c.review) c.review.byEmail = c.review.by ? emails.get(c.review.by) ?? null : null
  return done(c)
}

/** Copy a template's items onto a subject. Idempotent per template and subject. */
async function createFromTemplate(
  admin: SupabaseClient,
  fundId: string,
  template: { id: string; name: string; version: number; recordType: RecordType; items: any[] },
  subject: Subject,
  userId: string | null,
): Promise<Outcome<{ id: string; existing: boolean }>> {
  const { data: prior } = await (admin as any).from('checklists').select('id').eq('fund_id', fundId).eq('template_id', template.id).eq('subject_key', subject.key).maybeSingle()
  if (prior) return done({ id: prior.id, existing: true })
  const { data, error } = await (admin as any).from('checklists').insert({
    fund_id: fundId, template_id: template.id, template_name: template.name, template_version: template.version,
    record_type: template.recordType, subject_key: subject.key, subject_id: subject.subjectId, vehicle_id: subject.vehicleId,
    period_end: subject.periodEnd, title: subject.title, created_by: userId,
  }).select('id').single()
  if (error) {
    if (error.code === '23505') {
      const { data: again } = await (admin as any).from('checklists').select('id').eq('fund_id', fundId).eq('template_id', template.id).eq('subject_key', subject.key).maybeSingle()
      if (again) return done({ id: again.id, existing: true })
    }
    return dbFail(error, 'checklists.create')
  }
  const items = template.items.map((t, position) => ({
    checklist_id: data.id, fund_id: fundId, position, item_key: t.key, label: t.label, control: t.control ?? '',
    evidence_expected: t.evidence ?? '', how_to: t.how_to ?? '', auto_check: t.auto_check ?? null, required: t.required === true,
  }))
  if (items.length > 0) {
    const { error: itemsError } = await (admin as any).from('checklist_items').insert(items)
    if (itemsError) {
      await (admin as any).from('checklists').delete().eq('id', data.id)
      return dbFail(itemsError, 'checklists.create.items')
    }
  }
  return done({ id: data.id, existing: false })
}

/**
 * Start a checklist on a record from one of the fund's templates, and run its automatic checks.
 * Starting the same template on the same record again returns the one already there.
 */
export async function startChecklist(admin: SupabaseClient, actor: ChecklistActor, input: any): Promise<Outcome<Checklist & { existing: boolean }>> {
  const { access } = actor
  const tpl = await readTemplate(admin, access, input?.template_id)
  if (!tpl.ok) return tpl
  const template = tpl.value
  if (template.archived) return fail(400, `The template "${template.name}" is archived.`)
  const denied = checklistAccessProblem(access, { recordType: template.recordType, need: 'write' })
  if (denied) return fail(403, denied)
  const subject = await resolveSubject(admin, access.fundId, template.recordType, input ?? {}, access)
  if (!subject.ok) return subject

  const made = await createFromTemplate(admin, access.fundId, template, subject.value, actor.userId)
  if (!made.ok) return made
  if (!made.value.existing) {
    await recordAudit(admin, {
      fundId: access.fundId, vehicleId: subject.value.vehicleId, actorId: actor.userId, action: 'checklist.start',
      subjectType: 'checklist', subjectId: made.value.id,
      details: { recordType: template.recordType, template: template.name, version: template.version, subject: subject.value.key },
    })
    if (actor.userId) void logActivity(admin as any, access.fundId, actor.userId, 'checklist.start', { checklistId: made.value.id, recordType: template.recordType })
    await applyChecks(admin, access.fundId, made.value.id, subject.value)
  }
  const read = await readChecklist(admin, actor, made.value.id)
  if (!read.ok) return read
  return done({ ...read.value, existing: made.value.existing })
}

/**
 * Start every auto-attach template of this record type on a new record (a call just issued, a
 * distribution just declared). Never throws and never blocks the action that created the record:
 * a fund without checklists, or a database without the tables yet, simply gets none.
 */
export async function attachOnCreate(
  admin: SupabaseClient,
  fundId: string,
  recordType: RecordType,
  subjectId: string,
  userId: string | null,
): Promise<void> {
  try {
    const { data, error } = await (admin as any).from('checklist_templates').select('id, record_type, name, items, version, auto_attach, archived_at, description, updated_at')
      .eq('fund_id', fundId).eq('record_type', recordType).eq('auto_attach', true).is('archived_at', null)
    if (error || !Array.isArray(data) || data.length === 0) return
    const subject = await resolveSubject(admin, fundId, recordType, { subject_id: subjectId })
    if (!subject.ok) return
    for (const row of data) {
      const t = toTemplate(row)
      const made = await createFromTemplate(admin, fundId, t, subject.value, userId)
      if (!made.ok || made.value.existing) continue
      await recordAudit(admin, {
        fundId, vehicleId: subject.value.vehicleId, actorId: userId, action: 'checklist.start', subjectType: 'checklist', subjectId: made.value.id,
        details: { recordType, template: t.name, version: t.version, subject: subject.value.key, automatic: true },
      })
      await applyChecks(admin, fundId, made.value.id, subject.value)
    }
  } catch (e) {
    console.error('[checklists.attachOnCreate]', (e as Error).message)
  }
}

/**
 * Run each automatic check on a checklist's items. A pass ticks the item (done, automatic); a
 * failure records the result and re-opens an item only the check had ticked. Items marked not
 * applicable are left alone, and so is anything a person ticked.
 */
async function applyChecks(admin: SupabaseClient, fundId: string, checklistId: string, subject: Subject): Promise<{ ran: number; passed: number }> {
  const items = await loadItems(admin, fundId, [checklistId])
  const now = new Date().toISOString()
  let ran = 0, passed = 0
  for (const i of items) {
    if (!i.auto_check || i.status === 'not_applicable') continue
    const result = await runCheck(admin, fundId, i.auto_check, subject)
    ran++
    const check_result = { ...result, ranAt: now }
    let patch: Record<string, unknown> = { check_result, updated_at: now }
    if (result.passed) {
      passed++
      if (i.status !== 'done') patch = { ...patch, status: 'done', done_via: 'automatic', done_by: null, done_at: now }
    } else if (i.status === 'done' && i.done_via === 'automatic') {
      patch = { ...patch, status: 'open', done_via: null, done_by: null, done_at: null }
    }
    await (admin as any).from('checklist_items').update(patch).eq('id', i.id).eq('fund_id', fundId)
  }
  return { ran, passed }
}

async function subjectOf(admin: SupabaseClient, fundId: string, row: any): Promise<Outcome<Subject>> {
  const meta = RECORD_TYPE_META[row.record_type as RecordType]
  if (meta.subject === 'period') {
    return resolveSubject(admin, fundId, row.record_type, { vehicle: row.vehicle_id, period_end: row.period_end })
  }
  return resolveSubject(admin, fundId, row.record_type, { subject_id: row.subject_id })
}

/** Run a checklist's automatic checks again, now. */
export async function runChecklistChecks(admin: SupabaseClient, actor: ChecklistActor, id: unknown): Promise<Outcome<Checklist & { ran: number; passed: number }>> {
  const { access } = actor
  const row = await loadRow(admin, access, id)
  if (!row.ok) return row
  const denied = checklistAccessProblem(access, { recordType: row.value.record_type, need: 'write' })
  if (denied) return fail(403, denied)
  if (row.value.status === 'approved') return fail(409, 'This checklist is approved. Reopen it to run its checks again.')
  const subject = await subjectOf(admin, access.fundId, row.value)
  if (!subject.ok) return fail(409, `The record this checklist is on is gone or out of reach: ${subject.error}`)
  let result: { ran: number; passed: number }
  try { result = await applyChecks(admin, access.fundId, row.value.id, subject.value) } catch (e) { return dbFail(e as Error, 'checklists.checks') }
  await recordAudit(admin, {
    fundId: access.fundId, vehicleId: row.value.vehicle_id, actorId: actor.userId, action: 'checklist.checks',
    subjectType: 'checklist', subjectId: row.value.id, details: result,
  })
  const read = await readChecklist(admin, actor, row.value.id)
  if (!read.ok) return read
  return done({ ...read.value, ...result })
}

/** Clean an evidence list. Pure. */
export function parseEvidence(raw: unknown): { evidence: Evidence[] } | { error: string } {
  if (raw === undefined || raw === null) return { evidence: [] }
  const list = Array.isArray(raw) ? raw : [raw]
  if (list.length > EVIDENCE_MAX) return { error: `Attach up to ${EVIDENCE_MAX} pieces of evidence.` }
  const out: Evidence[] = []
  for (const e of list) {
    if (typeof e === 'string') { if (e.trim()) out.push({ kind: 'text', value: e.trim().slice(0, NOTE_MAX) }); continue }
    const kind = ['text', 'link', 'record', 'document'].includes((e as any)?.kind) ? (e as any).kind : 'text'
    const value = str((e as any)?.value)
    if (!value) return { error: 'Each piece of evidence needs a value: the text, link, record id or document.' }
    if (value.length > NOTE_MAX) return { error: `Keep each piece of evidence under ${NOTE_MAX} characters.` }
    const label = str((e as any)?.label).slice(0, 200)
    out.push({ kind, value, ...(label ? { label } : {}) })
  }
  return { evidence: out }
}

/**
 * The rule for changing one item, on its own so the tests pin it. Null when allowed; otherwise the
 * refusal. `checkPassed` is the item's automatic check, run just now, for an assistant's tick.
 */
export function itemChangeProblem(args: {
  checklistStatus: string
  status: ItemStatus
  note: string
  evidence: Evidence[]
  via: ChecklistActor['via']
  hasAutoCheck: boolean
  checkPassed?: boolean
}): string | null {
  if (args.checklistStatus === 'approved') return 'This checklist is approved. Reopen it before changing an item.'
  if ((args.status === 'not_applicable' || args.status === 'flagged') && !args.note) {
    return args.status === 'not_applicable' ? 'Say why the item does not apply (note).' : 'Say what is wrong (note).'
  }
  if (args.status === 'done' && args.via !== 'web' && args.evidence.length === 0) {
    if (!args.hasAutoCheck) return 'Attach evidence (what you checked, a figure, a link or a record id) to mark an item done from an assistant.'
    if (!args.checkPassed) return 'The item\'s automatic check does not pass yet, so it cannot be marked done without evidence.'
  }
  return null
}

/**
 * Change one item: done, not applicable, flagged or open again, with a note and evidence. `item`
 * is the item's id or key.
 */
export async function updateChecklistItem(admin: SupabaseClient, actor: ChecklistActor, input: any): Promise<Outcome<Checklist>> {
  const { access } = actor
  const row = await loadRow(admin, access, input?.checklist_id)
  if (!row.ok) return row
  const denied = checklistAccessProblem(access, { recordType: row.value.record_type, need: 'write' })
  if (denied) return fail(403, denied)

  const ref = str(input?.item)
  if (!ref) return fail(400, 'Name the item: its id or key.')
  const { data: items, error } = await (admin as any).from('checklist_items').select(ITEM_SELECT).eq('fund_id', access.fundId).eq('checklist_id', row.value.id)
  if (error) return dbFail(error, 'checklists.item.load')
  const item = ((items ?? []) as any[]).find(i => i.id === ref || i.item_key === ref)
  if (!item) return fail(404, `No item "${ref}" on this checklist.`)

  const status = (input?.status ?? item.status) as ItemStatus
  if (!(ITEM_STATUSES as readonly string[]).includes(status)) return fail(400, `status must be one of ${ITEM_STATUSES.join(', ')}.`)
  const note = input?.note !== undefined ? str(input.note) : (item.note ?? '')
  if (note.length > NOTE_MAX) return fail(400, `Keep the note under ${NOTE_MAX} characters.`)
  const parsed = parseEvidence(input?.evidence)
  if ('error' in parsed) return fail(400, parsed.error)
  const evidence = input?.evidence !== undefined ? parsed.evidence : ((item.evidence ?? []) as Evidence[])

  let checkPassed: boolean | undefined
  let checkResult: any = undefined
  if (status === 'done' && actor.via !== 'web' && evidence.length === 0 && item.auto_check) {
    const subject = await subjectOf(admin, access.fundId, row.value)
    if (subject.ok) {
      const r = await runCheck(admin, access.fundId, item.auto_check, subject.value)
      checkPassed = r.passed
      checkResult = { ...r, ranAt: new Date().toISOString() }
    }
  }
  const problem = itemChangeProblem({
    checklistStatus: row.value.status, status, note, evidence, via: actor.via, hasAutoCheck: !!item.auto_check, checkPassed,
  })
  if (problem) return fail(400, problem)

  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { status, note: note || null, evidence, updated_at: now }
  if (checkResult) patch.check_result = checkResult
  if (status === 'open') Object.assign(patch, { done_by: null, done_via: null, done_at: null })
  else if (status !== item.status || input?.note !== undefined || input?.evidence !== undefined) {
    Object.assign(patch, { done_by: actor.userId, done_via: (actor.via satisfies DoneVia), done_at: now })
  }
  const { error: upd } = await (admin as any).from('checklist_items').update(patch).eq('id', item.id).eq('fund_id', access.fundId)
  if (upd) return dbFail(upd, 'checklists.item.update')
  // Working a declined checklist again puts it back in progress.
  if (row.value.status === 'declined') {
    await (admin as any).from('checklists').update({ status: 'open', updated_at: now }).eq('id', row.value.id).eq('fund_id', access.fundId)
  } else {
    await (admin as any).from('checklists').update({ updated_at: now }).eq('id', row.value.id).eq('fund_id', access.fundId)
  }
  await recordAudit(admin, {
    fundId: access.fundId, vehicleId: row.value.vehicle_id, actorId: actor.userId, action: 'checklist.item',
    subjectType: 'checklist', subjectId: row.value.id, source: currentChangeSource(),
    details: { item: item.item_key, from: item.status, to: status, note: note || null, evidence: evidence.length, via: actor.via },
  })
  return readChecklist(admin, actor, row.value.id)
}

/** Members who may write in this area, apart from the reviewer. */
async function otherWriters(admin: SupabaseClient, fundId: string, type: RecordType, reviewerId: string): Promise<number> {
  const meta = RECORD_TYPE_META[type]
  const { data } = await (admin as any).from('fund_members').select('user_id, role').eq('fund_id', fundId)
  let n = 0
  for (const m of ((data as any[]) ?? [])) {
    if (m.role === 'viewer' || m.user_id === reviewerId) continue
    const ctx = await loadAccessContext(admin, fundId, m.user_id, m.role)
    if (hasAccess(ctx, meta.domain, 'write', meta.feature)) n++
  }
  return n
}

export type ReviewDecision = 'approve' | 'decline' | 'reopen'

/**
 * The review rule, on its own so the tests pin it. `workedItems` is whether the reviewer completed
 * any item themselves (an automatic check's tick is nobody's).
 */
export function reviewProblem(args: {
  decision: ReviewDecision
  status: string
  items: Pick<ChecklistItem, 'status' | 'required' | 'label'>[]
  workedItems: boolean
  otherWriters: number
  acknowledgeOpen: boolean
  comment: string
  byKey: boolean
}): { error: string; status: number; extra?: Record<string, unknown> } | { ok: true; selfApproved: boolean; openAtApproval: number } {
  if (args.byKey) return { status: 403, error: 'A checklist is reviewed by a person. An API key cannot approve, decline or reopen one.' }
  if (args.decision === 'reopen') {
    if (args.status !== 'approved') return { status: 409, error: 'Only an approved checklist can be reopened.' }
    if (!args.comment) return { status: 400, error: 'Say why it is being reopened (comment).' }
    return { ok: true, selfApproved: false, openAtApproval: 0 }
  }
  if (args.status === 'approved') return { status: 409, error: 'This checklist is already approved. Reopen it first.' }
  if (args.decision === 'decline') {
    if (!args.comment) return { status: 400, error: 'Say what needs doing before it can be approved (comment).' }
    return { ok: true, selfApproved: false, openAtApproval: 0 }
  }
  const outstanding = args.items.filter(i => i.status === 'open' || i.status === 'flagged')
  const required = outstanding.filter(i => i.required)
  if (required.length > 0) {
    return { status: 409, error: `Required item${required.length === 1 ? '' : 's'} still open: ${required.map(i => i.label).join('; ')}.` }
  }
  if (args.workedItems && args.otherWriters > 0) {
    return { status: 403, error: `You worked items on this checklist, so someone else has to approve it. ${args.otherWriters} other member${args.otherWriters === 1 ? '' : 's'} can.` }
  }
  if (outstanding.length > 0 && !args.acknowledgeOpen) {
    return {
      status: 409,
      error: `${outstanding.length} item${outstanding.length === 1 ? ' is' : 's are'} still open or flagged: ${outstanding.map(i => i.label).join('; ')}. Approve anyway with acknowledge_open: true, or finish them first.`,
      extra: { open: outstanding.map(i => i.label), needsAcknowledgement: true },
    }
  }
  return { ok: true, selfApproved: args.workedItems, openAtApproval: outstanding.length }
}

/** Approve, decline (with what to fix) or reopen a checklist. */
export async function reviewChecklist(admin: SupabaseClient, actor: ChecklistActor, input: any): Promise<Outcome<Checklist>> {
  const { access } = actor
  const row = await loadRow(admin, access, input?.checklist_id)
  if (!row.ok) return row
  const denied = checklistAccessProblem(access, { recordType: row.value.record_type, need: 'write' })
  if (denied) return fail(403, denied)
  const decision = input?.decision as ReviewDecision
  if (!['approve', 'decline', 'reopen'].includes(decision)) return fail(400, 'decision must be approve, decline or reopen.')
  if (!actor.userId) return fail(403, 'A checklist is reviewed by a person.')
  const comment = str(input?.comment)
  if (comment.length > NOTE_MAX) return fail(400, `Keep the comment under ${NOTE_MAX} characters.`)

  let raw: any[]
  try { raw = await loadItems(admin, access.fundId, [row.value.id]) } catch (e) { return dbFail(e as Error, 'checklists.review.items') }
  const items = raw.map(toItem)
  const workedItems = raw.some(i => i.done_by === actor.userId && i.status !== 'open')
  const others = decision === 'approve' && workedItems ? await otherWriters(admin, access.fundId, row.value.record_type, actor.userId) : 0
  const verdict = reviewProblem({
    decision, status: row.value.status, items, workedItems, otherWriters: others,
    acknowledgeOpen: input?.acknowledge_open === true, comment, byKey: actor.byKey === true,
  })
  if ('error' in verdict) return fail(verdict.status, verdict.error, verdict.extra)

  const now = new Date().toISOString()
  const patch = decision === 'reopen'
    ? { status: 'open', reviewed_by: actor.userId, reviewed_at: now, review_comment: comment, self_approved: false, open_at_approval: 0, updated_at: now }
    : decision === 'decline'
      ? { status: 'declined', reviewed_by: actor.userId, reviewed_at: now, review_comment: comment, self_approved: false, open_at_approval: 0, updated_at: now }
      : { status: 'approved', reviewed_by: actor.userId, reviewed_at: now, review_comment: comment || null, self_approved: verdict.selfApproved, open_at_approval: verdict.openAtApproval, updated_at: now }
  const { data: updated, error } = await (admin as any).from('checklists').update(patch)
    .eq('id', row.value.id).eq('fund_id', access.fundId).eq('status', row.value.status).select('id')
  if (error) return dbFail(error, 'checklists.review')
  if (!updated || (updated as any[]).length === 0) return fail(409, 'The checklist changed while you were reviewing it. Read it again.')
  await recordAudit(admin, {
    fundId: access.fundId, vehicleId: row.value.vehicle_id, actorId: actor.userId, action: 'checklist.review',
    subjectType: 'checklist', subjectId: row.value.id, reason: comment || null,
    details: { decision, selfApproved: verdict.selfApproved, openAtApproval: verdict.openAtApproval, counts: countItems(items) },
  })
  return readChecklist(admin, actor, row.value.id)
}
