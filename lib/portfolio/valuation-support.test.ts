import { describe, expect, it } from 'vitest'
import { askLines, flagsFor, isRoundDocument, markSupported, metricPeriodEnd, quarterStart } from './valuation-support-rules'
import { buildValuationSupportHtml, folderName, packFileName } from './valuation-support-pack'

const base = {
  holdingType: 'company' as const,
  lastMarkDate: '2026-09-30',
  latestFiguresDate: '2026-06-30',
  lastNavStatementDate: null,
  periodMarks: [],
  roundDocuments: [{ id: 'd1', filename: 'Series A Term Sheet.pdf', uploadedAt: '2025-01-10', sizeBytes: 10, storagePath: 'x' }],
  firstInvestmentDate: '2024-01-01',
  hasInvestments: true,
}

describe('valuation support rules', () => {
  it('finds the quarter start', () => {
    expect(quarterStart('2026-09-30')).toBe('2026-07-01')
    expect(quarterStart('2026-03-31')).toBe('2026-01-01')
    expect(quarterStart('2026-12-31')).toBe('2026-10-01')
  })

  it('ends a metric period on its last day', () => {
    expect(metricPeriodEnd({ period_year: 2026, period_quarter: 2, period_month: null })).toBe('2026-06-30')
    expect(metricPeriodEnd({ period_year: 2026, period_quarter: null, period_month: 2 })).toBe('2026-02-28')
    expect(metricPeriodEnd({ period_year: 2025, period_quarter: null, period_month: null })).toBe('2025-12-31')
  })

  it('reads round documents from their filenames', () => {
    expect(isRoundDocument('Series A Term Sheet.pdf')).toBe(true)
    expect(isRoundDocument('Stock_Purchase_Agreement.docx')).toBe(true)
    expect(isRoundDocument('SAFE - Acme.pdf')).toBe(true)
    expect(isRoundDocument('Q3 board deck.pdf')).toBe(false)
  })

  it('treats evidence-bearing marks as supported, manual ones only with a note or document', () => {
    expect(markSupported('nav_statement', null, 0)).toBe(true)
    expect(markSupported('manual', null, 0)).toBe(false)
    expect(markSupported('manual', 'Down round at a lower price', 0)).toBe(true)
    expect(markSupported('manual', '  ', 1)).toBe(true)
  })

  it('raises no flags for a well supported holding', () => {
    expect(flagsFor(base, '2026-07-01', '2026-09-30')).toEqual([])
  })

  it('flags stale figures, an old mark, an unsupported change and a missing round document', () => {
    expect(flagsFor({
      ...base,
      latestFiguresDate: '2025-12-31',
      lastMarkDate: '2026-03-31',
      periodMarks: [{ date: '2026-08-01', source: 'manual', change: -100_000, note: null, supported: false }],
      roundDocuments: [],
    }, '2026-07-01', '2026-09-30')).toEqual(['stale_figures', 'mark_before_period', 'mark_change_unsupported', 'no_round_document'])
  })

  it('does not ask a holding bought in the period for a mark', () => {
    expect(flagsFor({ ...base, lastMarkDate: null, firstInvestmentDate: '2026-08-15' }, '2026-07-01', '2026-09-30')).toEqual([])
  })

  it('uses the NAV statement for a fund holding and skips figures for digital assets', () => {
    const fund = { ...base, holdingType: 'fund' as const, latestFiguresDate: null, roundDocuments: [] }
    expect(flagsFor({ ...fund, lastNavStatementDate: '2026-06-30' }, '2026-07-01', '2026-09-30')).toEqual([])
    expect(flagsFor({ ...fund, lastNavStatementDate: null }, '2026-07-01', '2026-09-30')).toEqual(['stale_figures'])
    expect(flagsFor({ ...base, holdingType: 'digital_asset', latestFiguresDate: null, roundDocuments: [] }, '2026-07-01', '2026-09-30')).toEqual([])
  })

  it('writes one ask line per company that can answer something', () => {
    expect(askLines([
      { company: 'Acme', flags: ['stale_figures', 'no_round_document'] },
      { company: 'Northwind', flags: ['mark_before_period'] },
    ])).toEqual(['Acme: your latest financial statements and KPIs; the closing documents for your most recent round (term sheet and purchase agreement)'])
  })
})

describe('valuation support pack', () => {
  it('names folders uniquely and safely', () => {
    const used = new Set<string>()
    expect(folderName('Acme / Labs', used)).toBe('Acme - Labs')
    expect(folderName('acme - labs', used)).toBe('acme - labs (2)')
  })

  it('builds a cover, a summary row and a page per holding', () => {
    const s = {
      vehicle: 'Example Fund I', periodStart: '2026-07-01', periodEnd: '2026-09-30',
      counts: { holdings: 1, flagged: 1, byFlag: { stale_figures: 1, mark_before_period: 0, mark_change_unsupported: 0, no_round_document: 0 } },
      rows: [{
        companyId: 'c1', company: 'Acme <Labs>', holdingType: 'company' as const, fairValue: 250_000, cost: 100_000,
        lastMarkDate: '2026-09-30', lastMarkSource: 'manual' as const, periodMarks: [], latestFiguresDate: null, latestFiguresSource: null,
        figures: [], lastNavStatementDate: null, roundDocuments: [], periodDocuments: [], flags: ['stale_figures' as const], valuations: [],
      }],
    }
    const html = buildValuationSupportHtml(s, { fundName: 'Example Fund', currency: 'USD', generatedAt: '2026-10-05T12:00:00Z' })
    expect(html).toContain('Valuation support')
    expect(html).toContain('Acme &lt;Labs&gt;')
    expect(html).toContain('$250,000')
    expect(html).toContain('No figures dated within six months')
    expect(packFileName(s)).toBe('valuation-support-Example-Fund-I-2026-09-30.zip')
  })
})
