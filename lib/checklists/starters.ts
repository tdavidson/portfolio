// Starter templates: a generic first draft for each record type, for a fund to copy and make its
// own. Nothing here is any fund's practice; each fund edits its copy in the app, and the copy is
// what its checklists use. Generic wording only.

import type { RecordType, TemplateItem } from './types'

type StarterItem = Omit<TemplateItem, 'auto_check' | 'required'> & { auto_check?: string; required?: boolean }

export interface Starter {
  recordType: RecordType
  name: string
  description: string
  items: StarterItem[]
}

export const STARTERS: Starter[] = [
  {
    recordType: 'period_close',
    name: 'Quarter-end close',
    description: 'What has to be true before a quarter is closed and its figures are reported.',
    items: [
      { key: 'bank_reconciled', label: 'Bank reconciled', control: 'Every bank and brokerage account ties to its statement at the period end.', evidence: 'The statement balance and the book balance for each account.', how_to: 'Compare each account in the Bank page to the period-end statement and post or explain every difference.' },
      { key: 'no_drafts', label: 'No draft entries left', control: 'Nothing dated in the period is still a draft.', evidence: 'The automatic check.', how_to: 'Post or delete each draft dated on or before the period end.', auto_check: 'no_draft_entries', required: true },
      { key: 'valuations', label: 'Valuations updated', control: 'Every holding carries a mark as of the period end, with its basis.', evidence: 'The schedule of investments as of the period end.', how_to: 'Record a mark for each holding, citing the round, update or method behind it.' },
      { key: 'fees_expenses', label: 'Fees and expenses booked', control: 'Management fees and fund expenses for the period are booked and allocated.', evidence: 'The fee schedule for the period and the expense entries.', how_to: 'Compare booked fees to the fee schedule and confirm each expense is allocated to the right partners.' },
      { key: 'period_closed', label: 'Period closed', control: 'The period is closed in the books.', evidence: 'The automatic check.', how_to: 'Run the close for the period.', auto_check: 'period_closed' },
      { key: 'close_approved', label: 'Close approved', control: 'Someone other than the preparer approved the close.', evidence: 'The automatic check.', how_to: 'Ask a second person to review and approve the close.', auto_check: 'close_approved' },
    ],
  },
  {
    recordType: 'capital_call',
    name: 'Capital call',
    description: 'Checks before and after a call goes to partners.',
    items: [
      { key: 'purpose', label: 'Purpose and amount agreed', control: 'The call amount matches what it is for (investments, fees, expenses) and is within unfunded commitments.', evidence: 'The approved use of proceeds.', how_to: 'Compare the call to the pipeline and expense forecast, and check each partner\'s unfunded commitment covers their share.' },
      { key: 'lines', label: 'Partner amounts positive', control: 'Every partner line has a positive amount.', evidence: 'The automatic check.', how_to: 'Review the allocation before issuing.', auto_check: 'call_lines', required: true },
      { key: 'allocation', label: 'Allocation follows the LPA', control: 'Each partner\'s share follows the agreement and any side letter.', evidence: 'The allocation by partner against commitments.', how_to: 'Recompute two or three partners by hand and compare.' },
      { key: 'issued', label: 'Call issued', control: 'The call is issued, not left as a draft.', evidence: 'The automatic check.', how_to: 'Issue the call once the amounts are agreed.', auto_check: 'call_issued' },
      { key: 'posted', label: 'Posted to the books', control: 'The call is posted.', evidence: 'The automatic check.', how_to: 'Post the call\'s entry.', auto_check: 'call_posted' },
      { key: 'notices', label: 'Notices reviewed before sending', control: 'A person read a sample of notices, including wire details and due date.', evidence: 'A note naming the notices checked.', how_to: 'Open two or three notices and check amounts, due date and wire instructions.' },
    ],
  },
  {
    recordType: 'distribution',
    name: 'Distribution',
    description: 'Checks before a distribution is paid.',
    items: [
      { key: 'source', label: 'Proceeds received', control: 'The cash being distributed is in the bank.', evidence: 'The bank transaction for the proceeds.', how_to: 'Link the receipt in the Bank page.' },
      { key: 'waterfall', label: 'Waterfall applied', control: 'The split between partners and carry follows the agreement.', evidence: 'The waterfall run for the distribution.', how_to: 'Run the waterfall and compare it to the declared amounts.' },
      { key: 'lines', label: 'Partner amounts positive', control: 'Every partner line has a positive amount.', evidence: 'The automatic check.', how_to: 'Review the allocation before declaring.', auto_check: 'distribution_lines', required: true },
      { key: 'declared', label: 'Declared', control: 'The distribution is declared, not a draft or void.', evidence: 'The automatic check.', how_to: 'Declare it once the amounts are agreed.', auto_check: 'distribution_declared' },
      { key: 'signed_off', label: 'Calculation signed off', control: 'A reviewer signed off the calculation.', evidence: 'The automatic check.', how_to: 'Ask the reviewer to sign off on the Capital accounts page.', auto_check: 'distribution_signed_off' },
      { key: 'wires', label: 'Wire details verified', control: 'Payment details for each partner were verified out of band.', evidence: 'A note on how and when they were verified.', how_to: 'Call back on a known number for any new or changed wire instructions.' },
    ],
  },
  {
    recordType: 'lp_statements',
    name: 'Quarterly LP statements',
    description: 'Checks before a quarter\'s capital statements go to partners.',
    items: [
      { key: 'period_closed', label: 'Books closed', control: 'The quarter is closed.', evidence: 'The automatic check.', how_to: 'Close the quarter first.', auto_check: 'period_closed', required: true },
      { key: 'no_drafts', label: 'No draft entries left', control: 'Nothing dated in the quarter is still a draft.', evidence: 'The automatic check.', how_to: 'Post or delete each draft.', auto_check: 'no_draft_entries' },
      { key: 'review_clear', label: 'Statement review clear', control: 'The statement review has no open errors or warnings.', evidence: 'The automatic check.', how_to: 'Explain, ask about or accept each open finding.', auto_check: 'statement_review_no_open' },
      { key: 'review_signed', label: 'Statement review signed off', control: 'A reviewer signed off the quarter\'s review.', evidence: 'The automatic check.', how_to: 'Sign off on the Statement review page.', auto_check: 'statement_review_signed_off' },
      { key: 'sample', label: 'Sample statements read', control: 'A person read a sample of statements end to end.', evidence: 'A note naming the statements read.', how_to: 'Open two or three statements, including one partner with activity in the quarter.' },
    ],
  },
  {
    recordType: 'lp_letter',
    name: 'LP letter',
    description: 'Checks before a letter goes to partners.',
    items: [
      { key: 'figures', label: 'Figures tie to the books', control: 'Every figure in the letter matches the closed books or the statements.', evidence: 'A note listing the figures checked and their source.', how_to: 'Trace each figure to its report.' },
      { key: 'period_closed', label: 'Books closed for the quarter', control: 'The letter\'s quarter is closed.', evidence: 'The automatic check.', how_to: 'Close the quarter before finalising the letter.', auto_check: 'period_closed' },
      { key: 'company_facts', label: 'Company facts confirmed', control: 'What the letter says about each company is current and cleared to share.', evidence: 'The update or source behind each company paragraph.', how_to: 'Check each paragraph against the latest company update.' },
      { key: 'final', label: 'Marked final', control: 'The letter is marked final.', evidence: 'The automatic check.', how_to: 'Mark it final once reviewed.', auto_check: 'letter_final' },
    ],
  },
]

export function starterFor(type: RecordType): Starter | undefined {
  return STARTERS.find(s => s.recordType === type)
}
