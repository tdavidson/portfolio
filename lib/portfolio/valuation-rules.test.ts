import { describe, it, expect } from 'vitest'
import {
  askFor, assertQuarterEnd, checkInputs, isQuarterEnd, largeMove, previousQuarterEnd, proposalProblems, valuationStatus, weightsText,
  type OnHand,
} from './valuation-rules'
import { inAppWorkflow, valuationSkillFiles, valuationSkillVersion } from './valuation-skill'
import { buildValuationSupportHtml, memoFileName, memoHtml } from './valuation-support-pack'
import { methodText } from './valuation-support-rules'

describe('quarter ends', () => {
  it('accepts only calendar quarter ends', () => {
    expect(isQuarterEnd('2026-12-31')).toBe(true)
    expect(isQuarterEnd('2026-06-30')).toBe(true)
    expect(isQuarterEnd('2026-06-29')).toBe(false)
    expect(() => assertQuarterEnd('2026-11-30')).toThrow(/quarter end/)
    expect(assertQuarterEnd(' 2026-09-30 ')).toBe('2026-09-30')
  })

  it('steps back one quarter, across the year', () => {
    expect(previousQuarterEnd('2026-03-31')).toBe('2025-12-31')
    expect(previousQuarterEnd('2026-06-30')).toBe('2026-03-31')
    expect(previousQuarterEnd('2026-12-31')).toBe('2026-09-30')
  })
})

describe('valuation status', () => {
  const prepared = { memo: '# Memo', proposed_value: 100_000, applied_transaction_id: null }
  it('reads the staged mark first, then the saved memo', () => {
    expect(valuationStatus({ memo: null, proposed_value: null, applied_transaction_id: null }, null)).toBe('chosen')
    expect(valuationStatus(prepared, null)).toBe('prepared')
    expect(valuationStatus(prepared, 'pending')).toBe('staged')
    expect(valuationStatus(prepared, 'rejected')).toBe('rejected')
    expect(valuationStatus(prepared, 'failed')).toBe('failed')
    expect(valuationStatus({ ...prepared, applied_transaction_id: 't1' }, 'applied')).toBe('applied')
  })
})

describe('inputs the skill needs', () => {
  const base: OnHand = {
    periodEnd: '2026-12-31', figures: [], documents: [], pricedRounds: [], sharesHeld: 0, costHeld: 0, hasInvestments: false, priorMemo: false,
  }

  it('asks for everything when the app holds nothing, required items first', () => {
    const checks = checkInputs(base)
    expect(checks.filter(c => c.required).every(c => c.status === 'missing')).toBe(true)
    const ask = askFor(checks)!
    expect(ask.indexOf('Needed for the valuation:')).toBeLessThan(ask.indexOf('Would improve it:'))
    expect(ask).toContain('(equity bridge)')
  })

  it('finds what is on hand in figures, documents and the position', () => {
    const quarters = ['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31']
    const checks = checkInputs({
      ...base,
      figures: [...quarters.map(q => ({ metric: 'Revenue', periodEnd: q })), { metric: 'Cash balance', periodEnd: '2026-12-31' }, { metric: 'ARR', periodEnd: '2026-12-31' }],
      documents: ['Acme 2027 budget.xlsx', 'Acme cap table Q4.pdf', 'Board deck December.pdf'],
      pricedRounds: [{ date: '2025-05-01', sharePrice: 1.25 }],
      sharesHeld: 80_000, costHeld: 100_000, hasInvestments: true, priorMemo: true,
    })
    const by = Object.fromEntries(checks.map(c => [c.key, c.status]))
    expect(by).toMatchObject({
      financials: 'on_hand', cash_and_debt: 'on_hand', forecast: 'on_hand', cap_table: 'on_hand', last_round: 'partial',
      position: 'on_hand', kpis: 'on_hand', board_materials: 'on_hand', prior_memo: 'on_hand',
    })
  })

  it('does not count figures older than six months, or after the quarter end', () => {
    const checks = checkInputs({ ...base, figures: [{ metric: 'Cash', periodEnd: '2026-03-31' }, { metric: 'Cash', periodEnd: '2027-03-31' }] })
    expect(checks.find(c => c.key === 'cash_and_debt')!.status).toBe('missing')
  })
})

describe('a proposal', () => {
  const ok = { proposedValue: 150_000, rangeLow: 120_000, rangeHigh: 180_000, proposedSharePrice: null, weights: { market: 0.6, calibration: 0.4 }, memo: '# Memo' }
  it('passes when the mark sits in its range and the weights add up', () => {
    expect(proposalProblems(ok)).toEqual([])
  })
  it('refuses a mark outside its range, weights off 1, and no memo', () => {
    expect(proposalProblems({ ...ok, proposedValue: 200_000 }).join(' ')).toMatch(/outside the range/)
    expect(proposalProblems({ ...ok, weights: { market: 0.6, dcf: 0.6 } }).join(' ')).toMatch(/add up to 1/)
    expect(proposalProblems({ ...ok, memo: ' ' }).join(' ')).toMatch(/memo is required/)
  })
  it('flags a move of more than 25%', () => {
    expect(largeMove(100_000, 126_000)).toBe(true)
    expect(largeMove(100_000, 120_000)).toBe(false)
    expect(largeMove(null, 120_000)).toBe(false)
  })
  it('states the weights in words', () => {
    expect(weightsText({ market: 0.6, dcf: 0.2, calibration: 0.2 })).toBe('calibrated last round 20%, market multiples 60%, DCF 20%')
  })
})

describe('the skill as the app holds it', () => {
  it('bundles every file, with a version and the in-app section', () => {
    const files = valuationSkillFiles()
    expect(Object.keys(files)).toHaveLength(5)
    expect(files['SKILL.md']).toMatch(/^---\nname: portfolio-company-valuation\n/)
    expect(valuationSkillVersion()).toMatch(/^\d+\.\d+\.\d+$/)
    expect(inAppWorkflow()).toContain('propose_valuation_mark')
  })
})

describe('valuation support pack with a valued holding', () => {
  const memo = '# Acme valuation\n\n**Conclusion.** Fair value of $150,000.\n\n- Market multiples\n- Calibration\n\n| Method | Weight |\n| --- | --- |\n| Market | 60% |\n\n<script>x</script>'
  const row = {
    companyId: 'c1', company: 'Acme', holdingType: 'company' as const, fairValue: 150_000, cost: 100_000,
    lastMarkDate: '2026-12-31', lastMarkSource: 'manual' as const, periodMarks: [], latestFiguresDate: '2026-12-31', latestFiguresSource: null,
    figures: [], lastNavStatementDate: null, roundDocuments: [], periodDocuments: [], flags: [],
    valuations: [{
      valuationId: 'v1', vehicle: 'Example Fund I', method: 'valued' as const, methodLabel: 'Valued', status: 'applied', statusLabel: 'Mark posted',
      proposedValue: 150_000, rangeLow: 120_000, rangeHigh: 180_000, weights: 'market multiples 60%', summary: null, memo,
      skillVersion: '1.0.0', preparedAt: '2027-01-20T00:00:00Z', workbook: { id: 'd1', filename: 'Acme valuation.xlsx', uploadedAt: '2027-01-20', sizeBytes: 0, storagePath: null },
    }],
  }

  it('renders the memo safely and states the method', () => {
    const html = memoHtml(memo)
    expect(html).toContain('<strong>Conclusion.</strong>')
    expect(html).toContain('<li>Market multiples</li>')
    expect(html).toContain('<th>Method</th>')
    expect(html).not.toContain('<script>')
    expect(methodText(row)).toBe('Valued (Example Fund I: Mark posted)')
    expect(methodText({ holdingType: 'company', valuations: [] })).toBe('Held at last round')
  })

  it('puts the method in the summary and the memo on the holding page', () => {
    const s = {
      vehicle: 'Example Fund I', periodStart: '2026-10-01', periodEnd: '2026-12-31',
      counts: { holdings: 1, flagged: 0, byFlag: { stale_figures: 0, mark_before_period: 0, mark_change_unsupported: 0, no_round_document: 0 } },
      rows: [row],
    }
    const html = buildValuationSupportHtml(s, { fundName: 'Example Fund', currency: 'USD', generatedAt: '2027-01-21T12:00:00Z' })
    expect(html).toContain('Method this quarter')
    expect(html).toContain('Valuation memo')
    expect(html).toContain('Acme valuation.xlsx')
    expect(memoFileName(row.valuations[0], s.periodEnd)).toBe('Valuation memo 2026-12-31 Example Fund I.md')
  })
})
