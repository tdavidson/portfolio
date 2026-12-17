// The rules of valuation support, with no database access, so the page can share them:
// flags, labels, the round-document filename test and the Asks lines. The loader is
// valuation-support.ts.

import { daysBetween, type HoldingTypeLabel, type MarkSource } from './mark-status'

export type ValuationFlag = 'stale_figures' | 'mark_before_period' | 'mark_change_unsupported' | 'no_round_document'

export const FLAG_LABEL: Record<ValuationFlag, string> = {
  stale_figures: 'No figures dated within six months of the period end',
  mark_before_period: 'Last mark is dated before the period began',
  mark_change_unsupported: 'Mark change in the period with no note or document behind it',
  no_round_document: 'No round document on file',
}

/** What to ask a company for, by flag (the Asks prefill). Only flags a company can answer. */
export const FLAG_ASK: Partial<Record<ValuationFlag, string>> = {
  stale_figures: 'your latest financial statements and KPIs',
  no_round_document: 'the closing documents for your most recent round (term sheet and purchase agreement)',
  mark_change_unsupported: 'any recent financing, offer or other event that bears on your valuation',
}

/** A figure the company reported, with where it came from. */
export interface ReportedFigure {
  metric: string
  value: number | string
  unit: string | null
  period: string
  periodEnd: string
  sourceEmailId: string | null
  manual: boolean
}

export interface SupportDocument {
  id: string
  filename: string
  uploadedAt: string
  sizeBytes: number
  storagePath: string | null
}

export interface ValuationSupportRow {
  companyId: string
  company: string
  holdingType: HoldingTypeLabel
  fairValue: number
  cost: number
  lastMarkDate: string | null
  lastMarkSource: MarkSource | null
  /** Mark changes booked in the period, with what supports each. */
  periodMarks: { date: string; source: MarkSource; change: number | null; note: string | null; supported: boolean }[]
  /** The latest date the company's reported figures run through, at or before the period end. */
  latestFiguresDate: string | null
  latestFiguresSource: { emailId: string; subject: string | null; receivedAt: string | null } | null
  figures: ReportedFigure[]
  /** A fund holding's latest NAV statement date, its "figures". */
  lastNavStatementDate: string | null
  roundDocuments: SupportDocument[]
  /** Documents added to the holding during the period or the month after (evidence for a mark). */
  periodDocuments: SupportDocument[]
  flags: ValuationFlag[]
  /**
   * How the holding is carried this quarter, per entity that holds it (valuations.ts): held at the
   * last round, or valued, with the memo, workbook and proposal behind a valued one. Empty for a
   * company with no saved choice (held at the last round) and for fund holdings and digital assets.
   */
  valuations: SupportValuation[]
}

/** A holding's quarterly valuation, as the support page and pack show it. */
export interface SupportValuation {
  valuationId: string
  vehicle: string | null
  method: 'last_round' | 'valued'
  methodLabel: string
  status: string | null
  statusLabel: string | null
  proposedValue: number | null
  rangeLow: number | null
  rangeHigh: number | null
  weights: string | null
  summary: string | null
  memo: string | null
  skillVersion: string | null
  preparedAt: string | null
  workbook: SupportDocument | null
}

/** The method line for a row: held at the last round unless some entity values it. */
export function methodText(row: Pick<ValuationSupportRow, 'holdingType' | 'valuations'>): string {
  if (row.holdingType !== 'company') return row.holdingType === 'fund' ? 'Manager NAV' : 'Market price'
  const valued = row.valuations.filter(v => v.method === 'valued')
  if (valued.length === 0) return 'Held at last round'
  const label = valued.map(v => [v.vehicle, v.statusLabel].filter(Boolean).join(': ')).filter(Boolean).join('; ')
  return `Valued${label ? ` (${label})` : ''}`
}

export interface ValuationSupport {
  vehicle: string
  periodStart: string
  periodEnd: string
  rows: ValuationSupportRow[]
  counts: { holdings: number; flagged: number; byFlag: Record<ValuationFlag, number> }
}

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The first day of the calendar quarter that holds `periodEnd`. */
export function quarterStart(periodEnd: string): string {
  const [y, m] = periodEnd.split('-').map(Number)
  const q0 = Math.floor((m - 1) / 3) * 3 + 1
  return `${y}-${String(q0).padStart(2, '0')}-01`
}

function lastDayOfMonth(y: number, m: number): string {
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** The last day a metric period covers: a month, a quarter or a year. */
export function metricPeriodEnd(p: { period_year: number; period_quarter: number | null; period_month: number | null }): string {
  if (p.period_month) return lastDayOfMonth(p.period_year, p.period_month)
  if (p.period_quarter) return lastDayOfMonth(p.period_year, p.period_quarter * 3)
  return `${p.period_year}-12-31`
}

/** Filenames that read as a financing round's documents. */
const ROUND_DOC = /(term[\s_-]*sheet|purchase[\s_-]*agreement|\bspa\b|subscription|\bsafe\b|convertible|promissory|note[\s_-]*purchase|closing|side[\s_-]*letter|investors?[\s_-]*rights|voting[\s_-]*agreement|stock[\s_-]*purchase|share[\s_-]*purchase|series[\s_-]*[a-z]\b|seed|pre[\s_-]*seed|cap[\s_-]*table|409a|valuation)/i

export function isRoundDocument(filename: string): boolean {
  return ROUND_DOC.test(filename.replace(/\.[a-z0-9]+$/i, ' '))
}

/** Six months, as days: figures older than this before the period end do not support a mark. */
export const FIGURES_MAX_AGE_DAYS = 183

/** A mark change backed by evidence of its own kind, or by a note, or by a document of the period. */
export function markSupported(source: MarkSource, note: string | null, periodDocuments: number): boolean {
  if (source === 'nav_statement' || source === 'nav' || source === 'price' || source === 'round') return true
  return !!(note && note.trim()) || periodDocuments > 0
}

export function flagsFor(row: Pick<ValuationSupportRow, 'holdingType' | 'lastMarkDate' | 'latestFiguresDate' | 'lastNavStatementDate' | 'periodMarks' | 'roundDocuments'> & {
  firstInvestmentDate: string | null
  hasInvestments: boolean
}, periodStart: string, periodEnd: string): ValuationFlag[] {
  const flags: ValuationFlag[] = []
  if (row.holdingType !== 'digital_asset') {
    const figures = row.holdingType === 'fund' ? row.lastNavStatementDate : row.latestFiguresDate
    if (!figures || daysBetween(figures, periodEnd) > FIGURES_MAX_AGE_DAYS) flags.push('stale_figures')
  }
  const boughtInPeriod = !!row.firstInvestmentDate && row.firstInvestmentDate >= periodStart
  if (!boughtInPeriod && (!row.lastMarkDate || row.lastMarkDate < periodStart)) flags.push('mark_before_period')
  if (row.periodMarks.some(m => !m.supported)) flags.push('mark_change_unsupported')
  if (row.holdingType === 'company' && row.hasInvestments && row.roundDocuments.length === 0) flags.push('no_round_document')
  return flags
}

/** One line per flagged company for the Asks message: what is needed from them. */
export function askLines(rows: Pick<ValuationSupportRow, 'company' | 'flags'>[]): string[] {
  return rows
    .map(r => ({ company: r.company, needs: r.flags.map(f => FLAG_ASK[f]).filter((s): s is string => !!s) }))
    .filter(r => r.needs.length > 0)
    .map(r => `${r.company}: ${r.needs.join('; ')}`)
}
