import { describe, expect, it } from 'vitest'
import {
  administrator, applyExplanations, cashEvents, externalGl, glCompleteness, marksToDocuments,
  portfolioToLedger, rollForward, tokenPricing, type CashEvent,
} from './checks'
import { summarize } from './types'

const QE = '2026-09-30'

describe('externalGl', () => {
  it('is not applicable for a vehicle with no outside ledger', () => {
    const [r] = externalGl([], [], 1)
    expect(r.status).toBe('not_applicable')
  })

  it('is open when a kept ledger was not supplied', () => {
    const [r] = externalGl(['quickbooks'], [], 1)
    expect(r.status).toBe('open')
    expect(r.cause).toMatch(/QuickBooks/)
  })

  it('reports each differing line and unmapped balance, and ties a clean comparison', () => {
    const open = externalGl(['carta'], [{
      source: 'carta', accountsCompared: 10,
      lines: [{ code: '1000', name: 'Cash', ours: 100_000, theirs: 99_000, difference: 1_000 }],
      unmapped: [{ account: 'Suspense', balance: 250 }],
    }], 1)
    expect(open.map(r => r.status)).toEqual(['open', 'open'])
    const clean = externalGl(['carta'], [{ source: 'carta', accountsCompared: 10, lines: [], unmapped: [] }], 1)
    expect(clean).toHaveLength(1)
    expect(clean[0].status).toBe('tied')
  })
})

describe('glCompleteness', () => {
  it('opens unimported transactions and draft imports', () => {
    const r = glCompleteness(['quickbooks'], [{ source: 'quickbooks', unimported: [{ date: '2026-09-15', memo: 'Legal fees', ref: 'qb-1', amount: 5_000 }], skipped: [] }],
      [{ id: 'je-1', date: '2026-09-20', memo: 'Audit fee', source: 'quickbooks' }])
    expect(r.filter(x => x.status === 'open')).toHaveLength(2)
  })

  it('ties when everything is in the books', () => {
    const r = glCompleteness(['quickbooks'], [{ source: 'quickbooks', unimported: [], skipped: [] }], [])
    expect(r.map(x => x.status)).toEqual(['tied'])
  })
})

describe('cashEvents', () => {
  const window = { start: '2026-07-01', through: '2026-10-15' }
  const event = (over: Partial<CashEvent> = {}): CashEvent => ({
    id: 'ev-1', companyName: 'Example Fund II', kind: 'call', date: '2026-08-01', amount: 50_000, status: 'confirmed',
    documentId: 'doc-1',
    txn: { id: 'tx-1', date: '2026-08-02', amount: 50_000, entry: { id: 'je-1', date: '2026-08-02', amount: 50_000, status: 'posted' } },
    ...over,
  })

  it('ties a notice, transaction and entry that agree within the window', () => {
    const [r] = cashEvents([event()], [], window, 1)
    expect(r.status).toBe('tied')
  })

  it('opens a missing document, a date outside the window, or a draft entry', () => {
    expect(cashEvents([event({ documentId: null })], [], window, 1)[0].status).toBe('open')
    const late = event({ txn: { id: 'tx-1', date: '2026-08-20', amount: 50_000, entry: { id: 'je-1', date: '2026-08-20', amount: 50_000, status: 'posted' } } })
    expect(cashEvents([late], [], window, 1)[0].cause).toMatch(/more than 5 days/)
    const draft = event({ txn: { id: 'tx-1', date: '2026-08-02', amount: 50_000, entry: { id: 'je-1', date: '2026-08-02', amount: 50_000, status: 'draft' } } })
    expect(cashEvents([draft], [], window, 1)[0].cause).toMatch(/draft/)
  })

  it('opens a booked transaction with no notice', () => {
    const r = cashEvents([], [{ id: 'tx-9', companyName: 'Example Fund II', type: 'proceeds', date: '2026-09-01', amount: 10_000 }], window, 1)
    expect(r[0].status).toBe('open')
    expect(r[0].key).toBe('cash_events:txn:tx-9')
  })

  it('is not applicable with nothing in the window', () => {
    expect(cashEvents([event({ date: '2026-01-15' })], [], window, 1)[0].status).toBe('not_applicable')
  })
})

describe('marksToDocuments', () => {
  const fund = (asOf: string, documentId: string | null) => ({
    companyId: 'f1', name: 'Example Fund II', commitment: 1_000_000,
    statement: { id: 'nav-1', asOf, nav: 400_000, documentId, reportedContributions: 300_000, reportedDistributions: null },
    booksAtStatement: { carrying: 400_000, contributed: 300_000, distributed: 0 },
  })

  it('classifies a fund interest by its statement', () => {
    expect(marksToDocuments([fund(QE, 'doc-1')], [], QE, 1).holdings[0].status).toBe('statement')
    expect(marksToDocuments([fund('2026-06-30', 'doc-1')], [], QE, 1).holdings[0].status).toBe('prior')
    expect(marksToDocuments([fund(QE, null)], [], QE, 1).holdings[0].status).toBe('mark_only')
  })

  it('compares NAV and paid-in with the statement, and flags non-statement values as disclosures, not breaks', () => {
    const { checks } = marksToDocuments([fund('2026-06-30', 'doc-1')], [], QE, 1)
    expect(checks.filter(c => c.status === 'tied').map(c => c.subject)).toEqual(['Example Fund II NAV', 'Example Fund II paid-in to date'])
    expect(checks.find(c => c.subject === 'Example Fund II valuation')?.status).toBe('not_applicable')
    expect(summarize(checks).status).toBe('passed')
  })

  it('treats a direct holding as statement-backed only with a document', () => {
    const { holdings } = marksToDocuments([], [
      { companyId: 'c1', name: 'Acme', kind: 'company', markDate: '2026-03-31', documentId: 'doc-2' },
      { companyId: 'c2', name: 'Northwind', kind: 'company', markDate: '2026-03-31', documentId: null },
      { companyId: 't1', name: 'Token A', kind: 'token', markDate: '2026-09-29', documentId: null, priceSource: 'exchange close' },
    ], QE, 1)
    expect(holdings.map(h => h.status)).toEqual(['statement', 'mark_only', 'prior'])
  })
})

describe('portfolioToLedger', () => {
  it('lists totals and only the holdings that break', () => {
    const ledger = new Map([['c1', { cost: 100_000, marks: 50_000 }], ['c2', { cost: 200_000, marks: 0 }]])
    const r = portfolioToLedger({
      holdings: [{ companyId: 'c1', name: 'Acme', cost: 100_000, value: 150_000 }, { companyId: 'c2', name: 'Northwind', cost: 200_000, value: 210_000 }],
      ledger,
    }, 1)
    expect(r.map(x => x.subject)).toEqual(['Investments at cost', 'Investments at fair value', 'Northwind value'])
    expect(r[2].difference).toBe(10_000)
  })

  it('is not applicable without books', () => {
    expect(portfolioToLedger({ holdings: [], ledger: null }, 1)[0].status).toBe('not_applicable')
  })
})

describe('tokenPricing', () => {
  it('ties units × price at the quarter end with a source, and opens an undated or unsourced price', () => {
    const base = { companyId: 't1', name: 'Token A', walletUnits: 10, recordedUnits: 10, price: 2_000, priceDate: QE, priceSource: 'exchange close', value: 20_000 }
    expect(tokenPricing([base], QE, 1)[0].status).toBe('tied')
    expect(tokenPricing([{ ...base, priceDate: '2026-09-28' }], QE, 1)[0].status).toBe('open')
    expect(tokenPricing([{ ...base, priceSource: null }], QE, 1)[0].status).toBe('open')
    expect(tokenPricing([{ ...base, value: 25_000 }], QE, 1)[0].difference).toBe(-5_000)
  })
})

describe('rollForward', () => {
  it('ties the last letter forward through the period activity', () => {
    const r = rollForward({
      previous: { quarterEnd: '2026-06-30', nav: 1_000_000, contributedItd: 800_000, committed: 2_000_000 },
      previousLetter: 'Q2 2026',
      current: { nav: 1_100_000, contributedItd: 900_000, committed: 2_000_000 },
      activity: { beginning: 1_000_000, contributions: 100_000, ending: 1_100_000 },
    }, 1)
    expect(r.every(x => x.status === 'tied')).toBe(true)
  })

  it('is not applicable without an earlier figure set', () => {
    expect(rollForward({ previous: null, previousLetter: null, current: { nav: 1, contributedItd: 1, committed: 1 }, activity: null }, 1)[0].status).toBe('not_applicable')
  })
})

describe('administrator', () => {
  it('needs a statement review when the vehicle has an administrator', () => {
    const r = administrator({ hasAdministrator: true, administratorName: 'Example Admin', review: null, reference: [] }, 1)
    expect(r[0].status).toBe('open')
  })

  it('compares reference figures', () => {
    const r = administrator({
      hasAdministrator: true, administratorName: 'Example Admin',
      review: { id: 'rv-1', signedOff: true, open: [] },
      reference: [{ subject: 'Cash', theirs: 10_000, ours: 10_000, source: 'Example Admin balance sheet' }],
    }, 1)
    expect(r.map(x => x.status)).toEqual(['tied', 'tied'])
  })
})

describe('applyExplanations', () => {
  const [open] = portfolioToLedger({
    holdings: [{ companyId: 'c1', name: 'Acme', cost: 100_000, value: 100_000 }],
    ledger: new Map([['c1', { cost: 99_000, marks: 0 }]]),
  }, 1)

  it('explains a break while its difference is unchanged and reopens it when it moves', () => {
    const e = { checkKey: open.key, difference: open.difference, note: 'Timing', by: null, at: '2026-10-05T00:00:00Z' }
    expect(applyExplanations([open], [e])[0].status).toBe('explained')
    const moved = applyExplanations([{ ...open, difference: 2_000 }], [e])[0]
    expect(moved.status).toBe('open')
    expect(moved.cause).toMatch(/changed since/)
  })
})

describe('matching an administrator holding to ours', () => {
  it('ignores case, punctuation and a trailing legal form', async () => {
    const { sameHolding } = await import('./run')
    expect(sameHolding('Acme, Inc.', 'ACME')).toBe(true)
    expect(sameHolding('Northwind LLC', 'Northwind')).toBe(true)
    expect(sameHolding('Acme Labs', 'Acme')).toBe(false)
  })
})
