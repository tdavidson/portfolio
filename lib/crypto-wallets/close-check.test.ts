import { describe, it, expect } from 'vitest'
import { bookUnits, chainWarnings, missingPriceWarning, unitWarnings } from './close-check'

describe('bookUnits', () => {
  it('counts lots in and units out', () => {
    expect(bookUnits([
      { transaction_type: 'investment', shares_acquired: 10 },
      { transaction_type: 'income', shares_acquired: 1, income_settlement: 'in_kind' },
      { transaction_type: 'income', shares_acquired: 5, income_settlement: 'cash' },
      { transaction_type: 'cost_transfer', shares_acquired: 4, investment_cost: 100 },
      { transaction_type: 'cost_transfer', shares_acquired: 4, investment_cost: -100 },
      { transaction_type: 'proceeds', shares_acquired: 3 },
      { transaction_type: 'unrealized_gain_change', shares_acquired: null },
    ])).toBe(12)
  })
})

describe('unitWarnings', () => {
  it('says nothing when they agree, and names the holding when they do not', () => {
    expect(unitWarnings([{ name: 'Acme Token', ledger: 10, books: 10, symbols: ['ABC'] }], 'Example Fund I', '2026-03-31')).toEqual([])
    const w = unitWarnings([{ name: 'Acme Token', ledger: 12, books: 10, symbols: ['ABC'] }], 'Example Fund I', '2026-03-31')
    expect(w).toHaveLength(1)
    expect(w[0]).toContain('Acme Token (ABC) on Example Fund I')
  })
})

describe('chainWarnings', () => {
  it('names the wallet and token where the ledger and the chain part, and ignores rounding', () => {
    const out = chainWarnings([
      { wallet: 'Main wallet', symbol: 'ABC', ledger: '10', chain: '10', asOf: '2026-03-30' },
      { wallet: 'Main wallet', symbol: 'XYZ', ledger: '1.000000000001', chain: '1', asOf: '2026-03-30' },
      { wallet: 'Cold wallet', symbol: 'ABC', ledger: '5', chain: '7.5', asOf: '2026-03-29' },
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('Cold wallet: the ledger holds 5 ABC on 2026-03-29, the chain reported 7.5.')
  })
})

describe('missingPriceWarning', () => {
  it('lists the unpriced tokens, shortening a long list', () => {
    expect(missingPriceWarning([], 'Example Fund I', '2026-03-31')).toEqual([])
    expect(missingPriceWarning(['AAA', 'BBB'], 'Example Fund I', '2026-03-31')[0]).toContain('for AAA, BBB on Example Fund I')
    const many = missingPriceWarning(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'], 'Example Fund I', '2026-03-31')[0]
    expect(many).toContain('A, B, C, D, E, F, G, H and 2 more')
  })
})
