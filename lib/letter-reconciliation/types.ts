// Reconciliation behind a quarterly LP letter: the shapes a check, a holding's valuation and a run
// take. Pure types, shared by the checks, the store, the routes, the agent tools and the page.

export const CHECK_IDS = [
  'external_gl', 'gl_completeness', 'cash_events', 'marks_to_documents',
  'portfolio_to_ledger', 'token_pricing', 'roll_forward', 'administrator',
] as const
export type CheckId = (typeof CHECK_IDS)[number]

export const CHECK_LABELS: Record<CheckId, string> = {
  external_gl: 'Outside ledger to books',
  gl_completeness: 'Outside ledger completeness',
  cash_events: 'Cash events, three ways',
  marks_to_documents: 'Marks to documents',
  portfolio_to_ledger: 'Portfolio to books',
  token_pricing: 'Token pricing',
  roll_forward: 'Roll-forward from the last final letter',
  administrator: 'Administrator',
}

/**
 * tied: the two sides agree within tolerance. explained: they don't, and a person said why.
 * open: they don't, or one side is missing where it should exist. not_applicable: the vehicle has
 * nothing to compare here (no outside ledger, no tokens), said with the reason.
 */
export type CheckStatus = 'tied' | 'explained' | 'open' | 'not_applicable'

export interface Side {
  value: number | string | null
  /** Where the figure comes from: a document id, a report, an account. */
  source: string
}

export interface CheckResult {
  /** Stable across runs: the check and its subject. An explanation attaches to it. */
  key: string
  check: CheckId
  label: string
  subject?: string
  a: Side | null
  b: Side | null
  /** a − b, when both are amounts. */
  difference: number | null
  tolerance: number
  status: CheckStatus
  /** Why it is open or not applicable, or the likely cause of a difference. */
  cause?: string
  explanation?: { note: string; by: string | null; byName?: string | null; at: string }
}

/**
 * statement: valued by a document dated at the quarter end (a manager statement, a priced round on
 * file, a stored quarter-end price). prior: the latest documented valuation is dated before the
 * quarter end. mark_only: a mark with no document behind it.
 */
export type ValuationStatus = 'statement' | 'prior' | 'mark_only'

export type HoldingKind = 'company' | 'fund' | 'token'

export interface HoldingValuation {
  companyId: string
  name: string
  kind: HoldingKind
  markDate: string | null
  status: ValuationStatus
  documentId?: string | null
}

export interface ReconciliationSummary {
  status: 'passed' | 'open'
  checks: number
  tied: number
  explained: number
  open: number
  notApplicable: number
}

export function summarize(checks: CheckResult[]): ReconciliationSummary {
  const count = (s: CheckStatus) => checks.filter(c => c.status === s).length
  const open = count('open')
  return {
    status: open ? 'open' : 'passed',
    checks: checks.length,
    tied: count('tied'),
    explained: count('explained'),
    open,
    notApplicable: count('not_applicable'),
  }
}

export interface StoredReconciliation {
  id: string
  vehicle: { id: string; name: string }
  quarterEnd: string
  status: 'passed' | 'open'
  checks: CheckResult[]
  holdings: HoldingValuation[]
  summary: ReconciliationSummary
  inputs: Record<string, unknown>
  watermark: string | null
  runAt: string
  runBy: string | null
}

/** A vehicle's choice: advisory (checks flag only, the default) or required (they block mark_final). */
export interface LetterCheckSettings {
  mode: 'advisory' | 'required'
  tolerance: number
}

export const DEFAULT_LETTER_CHECK_SETTINGS: LetterCheckSettings = { mode: 'advisory', tolerance: 1 }
