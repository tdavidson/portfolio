// Checklist templates: a fund's own list of controls for one kind of record. Saving makes a new
// version; a checklist already started keeps the items and version it was started from.
//
// Seeing a template needs read on its record type's area; saving or archiving one needs write.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccessContext } from '@/lib/access/effective'
import { recordAudit } from '@/lib/audit/events'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { checkDef } from './check-catalogue'
import { starterFor } from './starters'
import {
  RECORD_TYPE_META, checklistAccessProblem, inSentence, isRecordType, readableRecordTypes,
  type ChecklistTemplate, type RecordType, type TemplateItem,
} from './types'

export const MAX_ITEMS = 60
const TEXT_MAX = 2000
const LABEL_MAX = 200
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SELECT = 'id, record_type, name, description, items, version, auto_attach, archived_at, updated_at'

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** A stable key from a label. Pure. */
export function keyFrom(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'item'
}

/**
 * Validate a template's items. Pure, so the tests pin it. Keys are kept when given (so a renamed
 * item keeps its history on checklists started later) and made from the label otherwise, unique.
 */
export function parseItems(raw: unknown, recordType: RecordType): { items: TemplateItem[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'A template needs at least one item.' }
  if (raw.length > MAX_ITEMS) return { error: `A template holds up to ${MAX_ITEMS} items.` }
  const seen = new Set<string>()
  const items: TemplateItem[] = []
  for (const [i, r] of raw.entries()) {
    const label = str((r as any)?.label)
    if (!label) return { error: `Item ${i + 1} needs a label.` }
    if (label.length > LABEL_MAX) return { error: `Item ${i + 1}'s label is over ${LABEL_MAX} characters.` }
    const fields = { control: str((r as any)?.control), evidence: str((r as any)?.evidence), how_to: str((r as any)?.how_to) }
    for (const [k, v] of Object.entries(fields)) if (v.length > TEXT_MAX) return { error: `Item ${i + 1}'s ${k} is over ${TEXT_MAX} characters.` }
    const auto = str((r as any)?.auto_check) || null
    if (auto) {
      const def = checkDef(auto)
      if (!def) return { error: `Item ${i + 1}: unknown automatic check "${auto}".` }
      if (!def.recordTypes.includes(recordType)) return { error: `Item ${i + 1}: the check "${auto}" does not apply to a ${inSentence(RECORD_TYPE_META[recordType].label)}.` }
    }
    let key = keyFrom(str((r as any)?.key) || label)
    if (seen.has(key)) { let n = 2; while (seen.has(`${key}_${n}`)) n++; key = `${key}_${n}` }
    seen.add(key)
    items.push({ key, label, ...fields, auto_check: auto, required: (r as any)?.required === true })
  }
  return { items }
}

export function toTemplate(r: any): ChecklistTemplate {
  return {
    id: r.id,
    recordType: r.record_type,
    name: r.name,
    description: r.description ?? '',
    items: (r.items ?? []) as TemplateItem[],
    version: r.version,
    autoAttach: r.auto_attach === true,
    archived: r.archived_at != null,
    updatedAt: r.updated_at,
  }
}

/** The fund's templates on the record types this person can see; archived ones only when asked. */
export async function listTemplates(
  admin: SupabaseClient,
  access: AccessContext,
  opts: { recordType?: unknown; includeArchived?: boolean } = {},
): Promise<Outcome<ChecklistTemplate[]>> {
  const denied = checklistAccessProblem(access, { recordType: opts.recordType, need: 'read' })
  if (denied) return fail(403, denied)
  const types = isRecordType(opts.recordType) ? [opts.recordType] : readableRecordTypes(access)
  let q = (admin as any).from('checklist_templates').select(SELECT).eq('fund_id', access.fundId).in('record_type', types)
  if (!opts.includeArchived) q = q.is('archived_at', null)
  const { data, error } = await q.order('record_type').order('name')
  if (error) return dbFail(error, 'checklists.templates.list')
  return done(((data ?? []) as any[]).map(toTemplate))
}

export async function readTemplate(admin: SupabaseClient, access: AccessContext, id: unknown): Promise<Outcome<ChecklistTemplate>> {
  if (typeof id !== 'string' || !UUID.test(id)) return fail(400, 'Give the template\'s id.')
  const { data, error } = await (admin as any).from('checklist_templates').select(SELECT).eq('fund_id', access.fundId).eq('id', id).maybeSingle()
  if (error) return dbFail(error, 'checklists.templates.read')
  if (!data || checklistAccessProblem(access, { recordType: data.record_type, need: 'read' })) return fail(404, 'No template with that id that you can see.')
  return done(toTemplate(data))
}

/**
 * Create a template, or save a new version of one. `from_starter: true` with no items fills it from
 * the generic starter for its record type. `archived: true` archives it (and false restores it);
 * checklists already started keep working.
 */
export async function saveTemplate(admin: SupabaseClient, access: AccessContext, userId: string | null, input: any): Promise<Outcome<ChecklistTemplate>> {
  const id = str(input?.id)
  let existing: any = null
  if (id) {
    if (!UUID.test(id)) return fail(400, 'id must be a template\'s id.')
    const { data, error } = await (admin as any).from('checklist_templates').select(SELECT).eq('fund_id', access.fundId).eq('id', id).maybeSingle()
    if (error) return dbFail(error, 'checklists.templates.load')
    if (!data) return fail(404, 'No template with that id.')
    existing = data
  }
  const recordType = existing?.record_type ?? input?.record_type
  if (!isRecordType(recordType)) return fail(400, 'Name the record_type the template is for.')
  if (existing && input?.record_type && input.record_type !== existing.record_type) return fail(400, 'A template\'s record type cannot change. Start a new template.')
  const denied = checklistAccessProblem(access, { recordType, need: 'write' })
  if (denied) return fail(403, denied)

  const starter = input?.from_starter === true ? starterFor(recordType) : undefined
  const name = str(input?.name) || existing?.name || starter?.name || ''
  if (!name) return fail(400, 'A template needs a name.')
  if (name.length > 120) return fail(400, 'Keep the name under 120 characters.')
  const description = input?.description !== undefined ? str(input.description) : (existing?.description ?? starter?.description ?? '')
  if (description.length > TEXT_MAX) return fail(400, `Keep the description under ${TEXT_MAX} characters.`)

  let items: TemplateItem[] | undefined
  const rawItems = input?.items ?? (starter && !existing ? starter.items : undefined)
  if (rawItems !== undefined) {
    const parsed = parseItems(rawItems, recordType)
    if ('error' in parsed) return fail(400, parsed.error)
    items = parsed.items
  } else if (!existing) {
    return fail(400, 'Give the template\'s items, or from_starter: true to begin from the generic starter.')
  }

  const now = new Date().toISOString()
  const row: Record<string, unknown> = { name, description, updated_by: userId, updated_at: now }
  if (items) row.items = items
  if (typeof input?.auto_attach === 'boolean') row.auto_attach = input.auto_attach
  if (typeof input?.archived === 'boolean') row.archived_at = input.archived ? (existing?.archived_at ?? now) : null

  let saved: any
  if (existing) {
    const changedItems = items !== undefined && JSON.stringify(items) !== JSON.stringify(existing.items)
    if (changedItems || name !== existing.name || description !== (existing.description ?? '')) row.version = existing.version + 1
    const { data, error } = await (admin as any).from('checklist_templates').update(row).eq('fund_id', access.fundId).eq('id', existing.id).select(SELECT).single()
    if (error) return error.code === '23505' ? fail(409, `There is already a ${inSentence(RECORD_TYPE_META[recordType as RecordType].label)} template called "${name}".`) : dbFail(error, 'checklists.templates.update')
    saved = data
  } else {
    const { data, error } = await (admin as any).from('checklist_templates').insert({
      fund_id: access.fundId, record_type: recordType, ...row, auto_attach: input?.auto_attach === true, created_by: userId,
    }).select(SELECT).single()
    if (error) return error.code === '23505' ? fail(409, `There is already a ${inSentence(RECORD_TYPE_META[recordType as RecordType].label)} template called "${name}".`) : dbFail(error, 'checklists.templates.insert')
    saved = data
  }

  await recordAudit(admin, {
    fundId: access.fundId, actorId: userId, action: 'checklist_template.save', subjectType: 'checklist_template', subjectId: saved.id,
    details: { recordType, name, version: saved.version, items: (saved.items ?? []).length, archived: saved.archived_at != null, created: !existing },
  })
  return done(toTemplate(saved))
}
