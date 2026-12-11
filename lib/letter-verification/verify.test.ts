import { describe, expect, it } from 'vitest'
import { checkNarrative, checkNumbers, checkTables, knownValues, narrativeCandidates, summarize } from './verify'
import type { FigureSetContents } from '@/lib/letter-reconciliation/figure-set'
import { numbersIn, type LetterBrief } from '@/lib/lp-letters/brief'

const fig = (value: number | null, source = 'Books') => ({ value, as_of: '2026-09-30', source })

const set: FigureSetContents = {
  quarter_end: '2026-09-30',
  vehicle: {
    committed: fig(20_000_000), pct_called: fig(0.65), contributions_itd: fig(13_000_000), distributions_itd: fig(2_000_000),
    investments_cost: fig(11_000_000), investments_value: fig(15_400_000), cash: fig(600_000), nav: fig(16_000_000),
  },
  holdings: [
    { company_id: 'c1', name: 'Acme', kind: 'company', commitment: null, paid_in_itd: 0, calls_quarter: 0, distributions_quarter: 0, distributions_itd: 0, value: 9_000_000, cost: 5_000_000, mark_date: '2026-09-30', valuation_status: 'statement', multiple: 1.8, as_of: '2026-09-30', source: 'Portfolio' },
    { company_id: 'f1', name: 'Example Fund II', kind: 'fund', commitment: 2_000_000, paid_in_itd: 1_200_000, calls_quarter: 100_000, distributions_quarter: 0, distributions_itd: 0, value: 1_400_000, cost: 1_200_000, mark_date: '2026-06-30', valuation_status: 'prior', multiple: 1.17, as_of: '2026-09-30', source: 'Fund register' },
  ],
}

const brief = { companies: [{ company: 'Acme' }], missing_information: [] } as unknown as LetterBrief

describe('checkNumbers', () => {
  it('matches rounded figures to the set and fails a number found nowhere', () => {
    const text = '## Fund performance\nNAV was $16.0M, with 65% of commitments called and Acme at 1.8x. We expect $3.3M more.'
    const { findings, stats } = checkNumbers(text, knownValues(set), [])
    expect(stats.fromFigureSet).toBe(3)
    expect(findings.map(f => f.quote)).toEqual(['$3.3M'])
    expect(findings[0].severity).toBe('failure')
  })

  it('accepts a number from the sources, and warns on a cited market figure', () => {
    const text = '## Market\nVenture funding fell 12.5% according to Example Research (2026).\n## Acme\nRevenue reached $4.2M.'
    const { findings, stats } = checkNumbers(text, knownValues(set), numbersIn('{"revenue":"$4.2M"}'))
    expect(stats.fromSources).toBe(1)
    expect(findings).toEqual([expect.objectContaining({ kind: 'market_statistic', severity: 'warning' })])
  })
})

describe('checkTables', () => {
  it('adds up a total row', () => {
    const ok = 'Company | Cost | Value\nAcme | 5,000,000 | 9,000,000\nNorthwind | 1,000,000 | 1,400,000\nTotal | 6,000,000 | 10,400,000'
    expect(checkTables(ok).findings).toEqual([])
    const bad = ok.replace('10,400,000', '10,500,000')
    expect(checkTables(bad).findings.map(f => f.kind)).toEqual(['table_arithmetic'])
  })
})

describe('checkNarrative', () => {
  it('names investors and other entities\' companies as failures', () => {
    const f = checkNarrative('We thank Jane Doe Capital. Northwind also grew.', brief, { investorNames: ['Jane Doe Capital'], otherCompanies: ['Northwind'], set })
    expect(f.map(x => x.kind)).toEqual(['investor_named', 'other_entity_company'])
  })

  it('requires a disclosure for a holding valued off a quarter-end statement', () => {
    expect(checkNarrative('Example Fund II grew this quarter.', brief, { investorNames: [], otherCompanies: [], set })
      .map(x => x.kind)).toEqual(['valuation_disclosure'])
    expect(checkNarrative('Example Fund II is carried at its June 30 statement plus calls since.', brief, { investorNames: [], otherCompanies: [], set }))
      .toEqual([])
  })
})

describe('narrativeCandidates and summarize', () => {
  it('collects claims and market figures, and fails a run with any failure', () => {
    const c = narrativeCandidates('## Market\nDeal volume rose 8% this year.\n## Acme\nAcme is the leading provider in its space.')
    expect(c.map(x => x.why)).toEqual(['market_statistic', 'claim'])
    const s = summarize([{ kind: 'unmatched_number', severity: 'failure', message: 'x' }, { kind: 'no_figure_set', severity: 'warning', message: 'y' }], { checked: 1, fromFigureSet: 0, fromSources: 0, unmatched: 1 }, 0)
    expect(s).toMatchObject({ status: 'failed', failures: 1, warnings: 1 })
  })
})
