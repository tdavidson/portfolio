import { describe, it, expect } from 'vitest'
import { bookUnits, unitWarnings } from './close-check'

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
