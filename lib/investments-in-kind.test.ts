import { describe, it, expect } from 'vitest'
import { computeSummary } from './investments'
import { inKindLinkProblem } from '@/lib/portfolio/in-kind-link'
import { bookUnitsByHolding } from '@/lib/crypto-wallets/cutover'
import type { InvestmentTransaction } from '@/lib/types/database'

// Linked in-kind proceeds: an exit paid in an asset (stock in an acquisition, a stablecoin a fund
// returned) and the receipt of that asset. Linked, the value counts once across the fund: the
// exited holding is credited with it, the received holding carries it as basis, and the fund's
// totals (sums of totalInvested and totalRealized) count neither as new money nor as cash.
// Invented companies and figures only.

const BASE = {
  fund_id: 'f', round_name: null, transaction_date: null, notes: null,
  investment_cost: null, interest_converted: 0, shares_acquired: null, share_price: null,
  cost_basis_exited: null, proceeds_received: null, proceeds_escrow: 0, proceeds_written_off: 0,
  proceeds_per_share: null, unrealized_value_change: null, current_share_price: null,
  postmoney_valuation: null, latest_postmoney_valuation: null, exit_valuation: null,
  ownership_pct: null, portfolio_group: 'Fund I', original_currency: null,
  original_investment_cost: null, original_share_price: null, original_postmoney_valuation: null,
  original_proceeds_received: null, original_proceeds_per_share: null, original_exit_valuation: null,
  original_unrealized_value_change: null, original_current_share_price: null,
  original_latest_postmoney_valuation: null, valuation_change_source: null, fx_rate: null,
  prior_fx_rate: null, fx_value_change: null, original_position_value: null,
  created_at: null, updated_at: null, consideration_in_kind: 0, in_kind_rolled: 0, in_kind_from_txn_id: null,
}
const txn = (o: Record<string, any>) => ({ ...BASE, ...o }) as unknown as InvestmentTransaction
const AS_OF = new Date('2026-06-30T00:00:00Z')

// Acme cost 1,000,000 and was bought for Northwind stock worth 3,000,000.
const acme = (rolled: number) => [
  txn({ id: 'a1', company_id: 'acme', transaction_type: 'investment', transaction_date: '2022-01-10', round_name: 'Seed', investment_cost: 1_000_000 }),
  txn({ id: 'a2', company_id: 'acme', transaction_type: 'proceeds', transaction_date: '2026-01-15', round_name: 'Seed', cost_basis_exited: 1_000_000, proceeds_received: 3_000_000, consideration_in_kind: 3_000_000, in_kind_rolled: rolled }),
]
const northwind = (linked: boolean) => [
  txn({ id: 'n1', company_id: 'northwind', transaction_type: 'investment', transaction_date: '2026-01-15', round_name: 'Common', investment_cost: 3_000_000, consideration_in_kind: 3_000_000, shares_acquired: 300_000, share_price: 10, in_kind_from_txn_id: linked ? 'a2' : null }),
]

describe('linked in-kind proceeds', () => {
  it('credits the exited holding, carries basis into the received one, and counts the value once in fund totals', () => {
    const a = computeSummary(acme(3_000_000), 'exited', AS_OF)
    const n = computeSummary(northwind(true), 'active', AS_OF)

    // The exited holding: credited with what it returned in kind.
    expect(a.totalInvested).toBe(1_000_000)
    expect(a.totalRealized).toBe(0)
    expect(a.totalRealizedInKind).toBe(3_000_000)
    expect(a.moic).toBeCloseTo(3, 6)

    // The received holding: the value is basis carried over, not new money.
    expect(n.totalInvested).toBe(0)
    expect(n.totalRolledInBasis).toBe(3_000_000)
    expect(n.unrealizedValue).toBe(3_000_000)
    expect(n.moic).toBeCloseTo(1, 6)

    // The fund: 1,000,000 invested, 3,000,000 of value, held once.
    const invested = a.totalInvested + n.totalInvested
    const value = a.totalRealized + n.totalRealized + n.unrealizedValue
    expect(invested).toBe(1_000_000)
    expect(value / invested).toBeCloseTo(3, 6)
  })

  it('leaves unlinked in-kind rows as they were', () => {
    const a = computeSummary(acme(0), 'exited', AS_OF)
    const n = computeSummary(northwind(false), 'active', AS_OF)
    expect(a.totalRealized).toBe(3_000_000)
    expect(a.totalRealizedInKind).toBe(0)
    expect(n.totalInvested).toBe(3_000_000)
    expect(n.totalRolledInBasis).toBe(0)
  })

  it('a partial recovery in a stablecoin keeps the written-down fund at zero and counts the coins once', () => {
    // Example Fund I cost 400,000, marked to zero, then returned 60,000 of a stablecoin.
    const fund = computeSummary([
      txn({ id: 'f1', company_id: 'fund1', transaction_type: 'investment', transaction_date: '2021-10-01', investment_cost: 400_000 }),
      txn({ id: 'f2', company_id: 'fund1', transaction_type: 'unrealized_gain_change', transaction_date: '2022-06-30', unrealized_value_change: -400_000 }),
      txn({ id: 'f3', company_id: 'fund1', transaction_type: 'proceeds', transaction_date: '2026-01-08', cost_basis_exited: 60_000, proceeds_received: 60_000, consideration_in_kind: 60_000, in_kind_rolled: 60_000 }),
      txn({ id: 'f4', company_id: 'fund1', transaction_type: 'unrealized_gain_change', transaction_date: '2026-03-31', unrealized_value_change: 60_000 }),
    ], 'active', AS_OF)
    const coin = computeSummary([
      txn({ id: 'c1', company_id: 'coin', transaction_type: 'investment', transaction_date: '2026-01-08', investment_cost: 60_000, consideration_in_kind: 60_000, shares_acquired: 60_000, share_price: 1, in_kind_from_txn_id: 'f3' }),
    ], 'active', AS_OF)
    expect(fund.unrealizedValue).toBe(0)
    expect(fund.totalRealized).toBe(0)
    expect(fund.moic).toBeCloseTo(60_000 / 400_000, 6)
    expect(coin.totalInvested).toBe(0)
    expect(coin.unrealizedValue).toBe(60_000)
    expect(fund.totalInvested + coin.totalInvested).toBe(400_000)
    expect(fund.totalRealized + coin.totalRealized + fund.unrealizedValue + coin.unrealizedValue).toBe(60_000)
  })
})

describe('inKindLinkProblem', () => {
  const source = { id: 'a2', fund_id: 'f', company_id: 'acme', transaction_type: 'proceeds', portfolio_group: 'Fund I', consideration_in_kind: 3_000_000, in_kind_rolled: 0 }
  const input = (o: Record<string, any> = {}) => ({
    fundId: 'f', sourceTxnId: 'a2', writeNames: null,
    receiver: { transaction_type: 'investment', company_id: 'northwind', portfolio_group: 'Fund I', consideration_in_kind: 3_000_000, investment_cost: 3_000_000, ...o },
  })

  it('accepts a receipt for the exit\'s in-kind consideration', () => {
    expect(inKindLinkProblem(source, input(), 0)).toBeNull()
  })

  it('refuses what the link cannot mean', () => {
    expect(inKindLinkProblem(source, input({ transaction_type: 'proceeds' }), 0)).toMatch(/goes on an investment/)
    expect(inKindLinkProblem(source, input({ consideration_in_kind: 0 }), 0)).toMatch(/consideration_in_kind/)
    expect(inKindLinkProblem(source, input({ company_id: 'acme' }), 0)).toMatch(/different holding/)
    expect(inKindLinkProblem(source, input({ portfolio_group: 'Fund II' }), 0)).toMatch(/same entity/)
    expect(inKindLinkProblem({ ...source, transaction_type: 'investment' }, input(), 0)).toMatch(/proceeds/)
    expect(inKindLinkProblem({ ...source, consideration_in_kind: 0 }, input(), 0)).toMatch(/paid in cash/)
    expect(inKindLinkProblem(null, input(), 0)).toMatch(/in this fund/)
  })

  it('refuses more than the exit has left, counting the receipt\'s own earlier link as free', () => {
    const taken = { ...source, in_kind_rolled: 2_500_000 }
    expect(inKindLinkProblem(taken, input({ consideration_in_kind: 1_000_000, investment_cost: 1_000_000 }), 0)).toMatch(/500000.00 of in-kind consideration left/)
    expect(inKindLinkProblem(taken, input({ consideration_in_kind: 1_000_000, investment_cost: 1_000_000 }), 600_000)).toBeNull()
  })
})

describe('bookUnitsByHolding', () => {
  it('sums the units a holding\'s books carry, and leaves out holdings whose units cannot be read', () => {
    const units = bookUnitsByHolding([
      { company_id: 'coin', transaction_type: 'investment', shares_acquired: 60_000, investment_cost: 60_000 },
      { company_id: 'coin', transaction_type: 'unrealized_gain_change', shares_acquired: null, investment_cost: null },
      { company_id: 'equity', transaction_type: 'investment', shares_acquired: null, investment_cost: 50_000 },
      { company_id: 'sold', transaction_type: 'investment', shares_acquired: 10, investment_cost: 10 },
      { company_id: 'sold', transaction_type: 'proceeds', shares_acquired: null, investment_cost: null },
    ])
    expect(units.get('coin')).toBe(60_000)
    expect(units.has('equity')).toBe(false)
    expect(units.has('sold')).toBe(false)
  })
})
