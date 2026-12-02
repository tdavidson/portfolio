// The automatic checks a checklist item can name, as a catalogue with no server imports, so the
// tool manifest, the template editor and validation list the same checks the runner runs
// (lib/checklists/checks.ts).

import type { RecordType } from './types'

export interface CheckDef {
  key: string
  label: string
  /** The record types it can run on. */
  recordTypes: RecordType[]
}

/** The catalogue, pure, for the template editor, the manifest and validation. */
export const CHECKS: CheckDef[] = [
  { key: 'period_closed', label: 'The books are closed for the period', recordTypes: ['period_close', 'lp_statements', 'lp_letter'] },
  { key: 'close_approved', label: 'The close is approved by a second person', recordTypes: ['period_close'] },
  { key: 'no_draft_entries', label: 'No draft journal entries dated on or before the period end', recordTypes: ['period_close', 'lp_statements'] },
  { key: 'statement_review_no_open', label: 'The statement review has no open errors or warnings', recordTypes: ['period_close', 'lp_statements', 'lp_letter'] },
  { key: 'statement_review_signed_off', label: 'The statement review is signed off', recordTypes: ['period_close', 'lp_statements', 'lp_letter'] },
  { key: 'call_issued', label: 'The call is issued, not a draft', recordTypes: ['capital_call'] },
  { key: 'call_lines', label: 'Every partner line on the call has a positive amount', recordTypes: ['capital_call'] },
  { key: 'call_posted', label: 'The call is posted to the books', recordTypes: ['capital_call'] },
  { key: 'distribution_declared', label: 'The distribution is declared, not a draft or void', recordTypes: ['distribution'] },
  { key: 'distribution_lines', label: 'Every partner line on the distribution has a positive amount', recordTypes: ['distribution'] },
  { key: 'distribution_posted', label: 'The distribution is posted to the books', recordTypes: ['distribution'] },
  { key: 'distribution_signed_off', label: 'The calculation is signed off by a reviewer', recordTypes: ['distribution'] },
  { key: 'letter_final', label: 'The letter is marked final', recordTypes: ['lp_letter'] },
]

export function checkDef(key: string): CheckDef | undefined {
  return CHECKS.find(c => c.key === key)
}

export function checksFor(type: RecordType): CheckDef[] {
  return CHECKS.filter(c => c.recordTypes.includes(type))
}
