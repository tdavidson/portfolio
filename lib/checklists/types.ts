// Checklists: the record types a checklist can sit on, the shapes of templates, checklists and
// items, and who may do what. Pure, with no server imports, so the tool manifest, the web pages and
// the service all read the same rules (docs/spec/checklists.md).

import type { Domain } from '@/lib/access/domains'
import { hasAccess, type AccessContext } from '@/lib/access/effective'
import type { FeatureKey } from '@/lib/types/features'

export const RECORD_TYPES = ['period_close', 'capital_call', 'distribution', 'lp_statements', 'lp_letter'] as const
export type RecordType = (typeof RECORD_TYPES)[number]

export interface RecordTypeMeta {
  label: string
  /** A record of this type is one row (a call), or a vehicle's period (a close). */
  subject: 'record' | 'period'
  /** The area a checklist on this record answers to: read to see it, write to work or review it. */
  domain: Domain
  feature?: FeatureKey
  /** How to name the record when starting a checklist on it. */
  subjectHint: string
}

export const RECORD_TYPE_META: Record<RecordType, RecordTypeMeta> = {
  period_close: {
    label: 'Period close', subject: 'period', domain: 'accounting',
    subjectHint: 'The vehicle and the period end (YYYY-MM-DD).',
  },
  capital_call: {
    label: 'Capital call', subject: 'record', domain: 'lp_capital',
    subjectHint: 'The capital call\'s id (lp_capital_calls lists them).',
  },
  distribution: {
    label: 'Distribution', subject: 'record', domain: 'lp_capital',
    subjectHint: 'The distribution\'s id (list_distributions lists them).',
  },
  lp_statements: {
    label: 'LP statements', subject: 'period', domain: 'lp_capital', feature: 'lp_tracking',
    subjectHint: 'The vehicle and the quarter end (YYYY-MM-DD) the statements are for.',
  },
  lp_letter: {
    label: 'LP letter', subject: 'record', domain: 'lp_relations', feature: 'lp_letters',
    subjectHint: 'The letter\'s id (lp_letters lists them).',
  },
}

export const ITEM_STATUSES = ['open', 'done', 'not_applicable', 'flagged'] as const
export type ItemStatus = (typeof ITEM_STATUSES)[number]

export const CHECKLIST_STATUSES = ['open', 'approved', 'declined'] as const
export type ChecklistStatus = (typeof CHECKLIST_STATUSES)[number]

export type DoneVia = 'web' | 'mcp' | 'api' | 'automatic'

/** One item as a template defines it. */
export interface TemplateItem {
  key: string
  label: string
  /** The control: what has to be true. */
  control: string
  /** What proves it. */
  evidence: string
  /** How to complete it, so a person and an assistant work it the same way. */
  how_to: string
  /** A built-in check that can tick it (lib/checklists/checks.ts). */
  auto_check: string | null
  /** Approval is refused while it is open, rather than warned about. */
  required: boolean
}

export interface ChecklistTemplate {
  id: string
  recordType: RecordType
  name: string
  description: string
  items: TemplateItem[]
  version: number
  autoAttach: boolean
  archived: boolean
  updatedAt: string
}

export interface Evidence {
  kind: 'text' | 'link' | 'record' | 'document'
  value: string
  label?: string
}

export interface ChecklistItem {
  id: string
  key: string
  label: string
  control: string
  evidenceExpected: string
  howTo: string
  autoCheck: string | null
  required: boolean
  status: ItemStatus
  note: string | null
  evidence: Evidence[]
  checkResult: { passed: boolean; summary: string; ranAt: string } | null
  doneBy: string | null
  doneByEmail?: string | null
  doneVia: DoneVia | null
  doneAt: string | null
}

export interface Checklist {
  id: string
  recordType: RecordType
  recordLabel: string
  title: string
  templateId: string | null
  templateName: string
  templateVersion: number
  subjectId: string | null
  vehicleId: string | null
  vehicle: string | null
  periodEnd: string | null
  status: ChecklistStatus
  counts: { total: number; done: number; notApplicable: number; flagged: number; open: number }
  review: { by: string | null; byEmail?: string | null; at: string | null; comment: string | null; selfApproved: boolean; openAtApproval: number } | null
  createdAt: string
  /** The page in the app. */
  link: string
  items?: ChecklistItem[]
}

export function isRecordType(v: unknown): v is RecordType {
  return typeof v === 'string' && (RECORD_TYPES as readonly string[]).includes(v)
}

/** May this person see (read) or work and review (write) checklists on this record type? */
export function canOnRecordType(access: AccessContext, type: RecordType, need: 'read' | 'write'): boolean {
  const meta = RECORD_TYPE_META[type]
  if (need === 'write' && access.role === 'viewer') return false
  return hasAccess(access, meta.domain, need, meta.feature)
}

/** The record types this person may see checklists on. */
export function readableRecordTypes(access: AccessContext): RecordType[] {
  return RECORD_TYPES.filter(t => canOnRecordType(access, t, 'read'))
}

/** The record types this person may work checklists on. */
export function writableRecordTypes(access: AccessContext): RecordType[] {
  return RECORD_TYPES.filter(t => canOnRecordType(access, t, 'write'))
}

/**
 * Null when this person may do this; otherwise the refusal. With no record type (a list, or a
 * read by id the service then checks), they need the level on some record type.
 */
export function checklistAccessProblem(access: AccessContext, args: { recordType?: unknown; need: 'read' | 'write' }): string | null {
  if (args.need === 'write' && access.role === 'viewer') return 'The read-only demo cannot change checklists.'
  const t = args.recordType
  if (t === undefined || t === null || t === '') {
    const some = args.need === 'write' ? writableRecordTypes(access) : readableRecordTypes(access)
    return some.length > 0 ? null : args.need === 'write'
      ? 'You cannot work checklists on any area of this fund.'
      : 'You cannot see checklists on any area of this fund.'
  }
  if (!isRecordType(t)) return `Unknown record type "${String(t)}". Use one of ${RECORD_TYPES.join(', ')}.`
  if (canOnRecordType(access, t, args.need)) return null
  const label = inSentence(RECORD_TYPE_META[t].label)
  return args.need === 'write' ? `You cannot change ${label} checklists.` : `You cannot see ${label} checklists.`
}

/** A record type's label inside a sentence: "period close", "LP letter". Pure. */
export function inSentence(label: string): string {
  return label.startsWith('LP ') ? label : label.charAt(0).toLowerCase() + label.slice(1)
}

/** Item counts. Pure. */
export function countItems(items: Pick<ChecklistItem, 'status'>[]): Checklist['counts'] {
  const c = { total: items.length, done: 0, notApplicable: 0, flagged: 0, open: 0 }
  for (const i of items) {
    if (i.status === 'done') c.done++
    else if (i.status === 'not_applicable') c.notApplicable++
    else if (i.status === 'flagged') c.flagged++
    else c.open++
  }
  return c
}
