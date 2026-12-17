// The rules of quarterly valuations, with no database access, so the page, the tools and the tests
// share them: the two methods, quarter ends, what the portfolio-company-valuation skill needs and
// whether the app holds it, a valuation's status, and the checks on a proposal before it is saved.
// The loader and writers are valuations.ts.

import { daysBetween } from './mark-status'

/** How a holding is carried at a quarter end. `last_round` is the default when no choice is saved. */
export type ValuationMethod = 'last_round' | 'valued'

export const VALUATION_METHODS: readonly ValuationMethod[] = ['last_round', 'valued']

export const METHOD_LABEL: Record<ValuationMethod, string> = {
  last_round: 'Held at last round',
  valued: 'Valued',
}

/**
 * Where a valued holding stands: `chosen` (to be valued, nothing prepared yet), `prepared` (memo and
 * proposal saved), `staged` (the mark waits for approval), `applied` (posted), `rejected` or
 * `failed` (the staged mark was declined or could not post; prepare and stage again).
 */
export type ValuationStatus = 'chosen' | 'prepared' | 'staged' | 'applied' | 'rejected' | 'failed'

export const STATUS_LABEL: Record<ValuationStatus, string> = {
  chosen: 'To be valued',
  prepared: 'Memo ready, mark not staged',
  staged: 'Mark waiting for approval',
  applied: 'Mark posted',
  rejected: 'Staged mark declined',
  failed: 'Staged mark failed',
}

/** One holding in one entity, with its method for the quarter (valuations.ts listValuationChoices). */
export interface ValuationChoice {
  companyId: string
  company: string
  vehicleId: string
  vehicle: string
  method: ValuationMethod
  methodLabel: string
  status: ValuationStatus | null
  valuationId: string | null
  proposedValue: number | null
  summary: string | null
}

export function valuationStatus(row: { memo: string | null; proposed_value: number | string | null; applied_transaction_id: string | null }, pendingStatus: string | null): ValuationStatus {
  if (row.applied_transaction_id) return 'applied'
  if (pendingStatus === 'pending' || pendingStatus === 'approved') return 'staged'
  if (pendingStatus === 'applied') return 'applied'
  if (!row.memo || row.proposed_value == null) return 'chosen'
  if (pendingStatus === 'rejected') return 'rejected'
  if (pendingStatus === 'failed') return 'failed'
  return 'prepared'
}

// ---------------------------------------------------------------------------------------------
// Quarter ends
// ---------------------------------------------------------------------------------------------

const QUARTER_END = /^\d{4}-(03-31|06-30|09-30|12-31)$/

export function isQuarterEnd(date: string): boolean {
  return QUARTER_END.test(date)
}

/** The quarter end before this one. */
export function previousQuarterEnd(periodEnd: string): string {
  const y = Number(periodEnd.slice(0, 4))
  switch (periodEnd.slice(5)) {
    case '03-31': return `${y - 1}-12-31`
    case '06-30': return `${y}-03-31`
    case '09-30': return `${y}-06-30`
    default: return `${y}-09-30`
  }
}

export function assertQuarterEnd(periodEnd: unknown): string {
  const s = typeof periodEnd === 'string' ? periodEnd.trim() : ''
  if (!isQuarterEnd(s)) throw new Error('period_end must be a calendar quarter end: YYYY-03-31, YYYY-06-30, YYYY-09-30 or YYYY-12-31.')
  return s
}

// ---------------------------------------------------------------------------------------------
// What the skill needs (its references/data-request.md), and whether the app holds it
// ---------------------------------------------------------------------------------------------

export type InputKey =
  | 'financials' | 'cash_and_debt' | 'forecast' | 'cap_table' | 'last_round' | 'position'
  | 'kpis' | 'long_forecast' | 'board_materials' | 'market_evidence' | 'valuation_policy' | 'prior_memo'

export interface InputCheck {
  key: InputKey
  required: boolean
  item: string
  for: string
  /** `on_hand`: the app holds it; `partial`: some of it; `missing`: ask for it. */
  status: 'on_hand' | 'partial' | 'missing'
  /** What the app found, or what is lacking. */
  detail: string
}

const ITEMS: Record<InputKey, { required: boolean; item: string; for: string }> = {
  financials: { required: true, item: 'Income statement for at least the last four quarters, ideally three years', for: 'Revenue base for multiples, margins, trend' },
  cash_and_debt: { required: true, item: 'Cash, debt and debt-like items at the quarter end', for: 'Equity bridge' },
  forecast: { required: true, item: 'The current budget or forecast for the next 12 to 24 months, with the date it was made', for: 'NTM revenue for multiples; DCF if longer' },
  cap_table: { required: true, item: 'Cap table at the quarter end: every class with shares, issue price, preference, seniority, participation, conversion; options, warrants, SAFEs and notes', for: "Allocating equity value to the fund's shares" },
  last_round: { required: true, item: "Last round: date, price per share, amount raised, lead, and whether it was arm's length", for: 'Calibration' },
  position: { required: true, item: "The fund's position: classes, share counts, cost, last quarter's mark and its method", for: 'The mark and the change from last quarter' },
  kpis: { required: false, item: 'KPIs for its business model (ARR, net revenue retention, gross margin, GMV, burn)', for: 'Choosing comps and the multiple within the range' },
  long_forecast: { required: false, item: 'A three- to five-year forecast', for: 'DCF' },
  board_materials: { required: false, item: 'Board materials for the quarter', for: 'Milestones, risks, financing plans' },
  market_evidence: { required: false, item: 'Secondary sales, tender offers, term sheets or acquisition approaches since the last round', for: 'Market evidence' },
  valuation_policy: { required: false, item: "The fund's valuation policy", for: 'Method and weighting rules' },
  prior_memo: { required: false, item: "Last quarter's valuation memo for this company", for: 'Consistency' },
}

/** Document filenames by what they are evidence of. */
const DOC_PATTERNS: Partial<Record<InputKey, RegExp>> = {
  financials: /(financial|p\s*&\s*l|\bpnl\b|income[\s_-]*statement|balance[\s_-]*sheet|management[\s_-]*accounts|monthly[\s_-]*report|quarterly[\s_-]*report|investor[\s_-]*update)/i,
  forecast: /(budget|forecast|projection|operating[\s_-]*plan|\bplan\b|financial[\s_-]*model)/i,
  long_forecast: /(5[\s_-]*year|five[\s_-]*year|3[\s_-]*year|three[\s_-]*year|long[\s_-]*range|lrp)/i,
  cap_table: /(cap[\s_-]*table|captable|capitali[sz]ation|charter|certificate[\s_-]*of[\s_-]*incorporation|articles[\s_-]*of[\s_-]*association)/i,
  board_materials: /(board[\s_-]*(deck|pack|materials|meeting|book)|\bbod\b)/i,
  market_evidence: /(secondary|tender|term[\s_-]*sheet|\bloi\b|letter[\s_-]*of[\s_-]*intent|acquisition|offer)/i,
  valuation_policy: /valuation[\s_-]*policy/i,
}

export function documentsFor(key: InputKey, filenames: string[]): string[] {
  const re = DOC_PATTERNS[key]
  return re ? filenames.filter(f => re.test(f.replace(/\.[a-z0-9]+$/i, ' '))) : []
}

const CASH_OR_DEBT = /(cash|debt|loan|borrow|venture[\s_-]*debt|runway)/i
const KPI = /(arr|mrr|retention|nrr|ndr|gross[\s_-]*margin|gmv|take[\s_-]*rate|burn|cac|churn|customers|bookings)/i

/** What the app holds for one holding at the quarter end, as the brief gathered it. */
export interface OnHand {
  periodEnd: string
  /** Each reported figure: metric name and the last day its period covers. */
  figures: { metric: string; periodEnd: string }[]
  documents: string[]
  /** Transactions with a share price (rounds and priced investments), newest last. */
  pricedRounds: { date: string; sharePrice: number }[]
  sharesHeld: number
  costHeld: number
  hasInvestments: boolean
  priorMemo: boolean
}

const RECENT_DAYS = 183

export function checkInputs(h: OnHand): InputCheck[] {
  const recent = h.figures.filter(f => f.periodEnd <= h.periodEnd && daysBetween(f.periodEnd, h.periodEnd) <= RECENT_DAYS)
  const periods = new Set(h.figures.filter(f => f.periodEnd <= h.periodEnd).map(f => f.periodEnd))
  const out: InputCheck[] = []
  const add = (key: InputKey, status: InputCheck['status'], detail: string) => out.push({ key, ...ITEMS[key], status, detail })

  const finDocs = documentsFor('financials', h.documents)
  if (recent.length > 0 && periods.size >= 4) add('financials', 'on_hand', `Reported figures for ${periods.size} periods, the latest through ${maxOf(recent.map(f => f.periodEnd))}.`)
  else if (recent.length > 0 || finDocs.length > 0) add('financials', 'partial', recent.length > 0 ? `Figures for only ${periods.size} period${periods.size === 1 ? '' : 's'}; four quarters are needed.` : `No reported figures in the app; documents that may hold them: ${finDocs.join(', ')}.`)
  else add('financials', 'missing', 'No figures dated within six months of the quarter end.')

  const cash = recent.filter(f => CASH_OR_DEBT.test(f.metric))
  add('cash_and_debt', cash.length > 0 ? 'on_hand' : 'missing', cash.length > 0 ? `Reported: ${uniq(cash.map(f => f.metric)).join(', ')}.` : 'No cash or debt figure within six months of the quarter end.')

  const fc = documentsFor('forecast', h.documents)
  add('forecast', fc.length > 0 ? 'on_hand' : 'missing', fc.length > 0 ? `Documents: ${fc.join(', ')}. Check the date it was made.` : 'No budget or forecast on file.')

  const ct = documentsFor('cap_table', h.documents)
  add('cap_table', ct.length > 0 ? 'on_hand' : 'missing', ct.length > 0 ? `Documents: ${ct.join(', ')}. Check it is as of the quarter end.` : 'No cap table or charter on file.')

  const last = h.pricedRounds.filter(r => r.date <= h.periodEnd).at(-1)
  add('last_round', last ? 'partial' : 'missing', last
    ? `A price of ${last.sharePrice} per share on ${last.date} is recorded. Confirm the amount raised, the lead and whether it was arm's length.`
    : 'No round with a price per share is recorded.')

  if (!h.hasInvestments) add('position', 'missing', 'No investment is recorded for this holding in this entity.')
  else if (h.sharesHeld > 0) add('position', 'on_hand', `Shares, cost and marks are recorded (${h.sharesHeld.toLocaleString('en-US')} shares).`)
  else add('position', 'partial', 'Cost and marks are recorded, but no share counts: confirm the classes and shares held.')

  const kpis = recent.filter(f => KPI.test(f.metric))
  add('kpis', kpis.length > 0 ? 'on_hand' : 'missing', kpis.length > 0 ? `Reported: ${uniq(kpis.map(f => f.metric)).join(', ')}.` : 'No KPI for its business model within six months.')
  const lf = documentsFor('long_forecast', h.documents)
  add('long_forecast', lf.length > 0 ? 'on_hand' : 'missing', lf.length > 0 ? `Documents: ${lf.join(', ')}.` : 'None on file; without one, leave the DCF out.')
  const bm = documentsFor('board_materials', h.documents)
  add('board_materials', bm.length > 0 ? 'on_hand' : 'missing', bm.length > 0 ? `Documents: ${bm.join(', ')}.` : 'None on file.')
  const me = documentsFor('market_evidence', h.documents)
  add('market_evidence', me.length > 0 ? 'partial' : 'missing', me.length > 0 ? `Documents that may bear on it: ${me.join(', ')}.` : 'None on file. Ask whether there was any.')
  const vp = documentsFor('valuation_policy', h.documents)
  add('valuation_policy', vp.length > 0 ? 'on_hand' : 'missing', vp.length > 0 ? `Documents: ${vp.join(', ')}.` : 'Not in the app. Ask whether the fund has one.')
  add('prior_memo', h.priorMemo ? 'on_hand' : 'missing', h.priorMemo ? "Last quarter's memo is saved with last quarter's valuation." : 'No valuation memo saved for last quarter.')
  return out
}

/** The one message asking for what is missing, required items first, each with what it is for. */
export function askFor(checks: InputCheck[]): string | null {
  const gaps = checks.filter(c => c.status !== 'on_hand')
  if (gaps.length === 0) return null
  const line = (c: InputCheck) => `- ${c.item} (${c.for.charAt(0).toLowerCase()}${c.for.slice(1)}).${c.status === 'partial' ? ` ${c.detail}` : ''}`
  const req = gaps.filter(c => c.required)
  const opt = gaps.filter(c => !c.required)
  return [
    ...(req.length ? ['Needed for the valuation:', ...req.map(line)] : []),
    ...(opt.length ? [...(req.length ? [''] : []), 'Would improve it:', ...opt.map(line)] : []),
  ].join('\n')
}

function uniq(xs: string[]): string[] { return Array.from(new Set(xs)) }
function maxOf(xs: string[]): string { return xs.reduce((a, b) => (b > a ? b : a), xs[0] ?? '') }

// ---------------------------------------------------------------------------------------------
// A proposal, checked before it is saved
// ---------------------------------------------------------------------------------------------

export interface MethodWeights { calibration?: number; market?: number; dcf?: number }

export interface Proposal {
  proposedValue: number
  rangeLow: number
  rangeHigh: number
  proposedSharePrice: number | null
  weights: MethodWeights | null
  memo: string
}

/** The proposal's problems, in words; empty when it can be saved. */
export function proposalProblems(p: Proposal): string[] {
  const out: string[] = []
  const finite = (n: number) => Number.isFinite(n)
  if (!finite(p.proposedValue) || p.proposedValue < 0) out.push('proposed_value must be a number, zero or more: the fund\'s total value for this holding.')
  if (!finite(p.rangeLow) || !finite(p.rangeHigh)) out.push('range_low and range_high are required.')
  else if (p.rangeLow > p.rangeHigh) out.push('range_low is above range_high.')
  else if (finite(p.proposedValue) && (p.proposedValue < p.rangeLow || p.proposedValue > p.rangeHigh)) out.push('The proposed value sits outside the range; the skill puts the mark inside it.')
  if (p.proposedSharePrice != null && (!finite(p.proposedSharePrice) || p.proposedSharePrice < 0)) out.push('proposed_share_price must be a number, zero or more.')
  if (p.weights) {
    const vals = Object.values(p.weights).filter((v): v is number => v != null)
    if (vals.some(v => !finite(v) || v < 0 || v > 1)) out.push('Each method weight is a fraction between 0 and 1.')
    else if (vals.length && Math.abs(vals.reduce((a, b) => a + b, 0) - 1) > 0.005) out.push('The method weights must add up to 1.')
  }
  if (!p.memo.trim()) out.push('memo is required: the valuation memo, in markdown.')
  return out
}

/** A move of more than 25% from last quarter, which the skill requires the memo to explain. */
export function largeMove(prior: number | null, proposed: number): boolean {
  if (prior == null || prior === 0) return false
  return Math.abs(proposed - prior) / Math.abs(prior) > 0.25
}

export function weightsText(w: MethodWeights | null | undefined): string | null {
  if (!w) return null
  const parts = ([['calibration', 'calibrated last round'], ['market', 'market multiples'], ['dcf', 'DCF']] as const)
    .filter(([k]) => (w[k] ?? 0) > 0)
    .map(([k, label]) => `${label} ${Math.round((w[k] ?? 0) * 100)}%`)
  return parts.length ? parts.join(', ') : null
}
