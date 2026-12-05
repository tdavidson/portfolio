import { describe, it, expect } from 'vitest'
import { allocate, groupRows, planGroup, type PlanRow, type PlanToken, type PlanWallet } from './posting-plan'

// Invented wallets, tokens and holdings only.
const W: PlanWallet = { id: 'w1', vehicle: 'Example Fund I', label: 'Main', address: '0xaaaa000000000000000000000000000000001111' }
const tokens = new Map<string, PlanToken>([
  ['eth', { id: 'eth', symbol: 'ETH', companyId: 'h-eth', status: 'active' }],
  ['usdc', { id: 'usdc', symbol: 'USDC', companyId: 'h-usdc', status: 'active' }],
  ['abc', { id: 'abc', symbol: 'ABC', companyId: 'h-abc', status: 'active' }],
  ['loose', { id: 'loose', symbol: 'XYZ', companyId: null, status: 'active' }],
])
const ctx = {
  wallets: new Map([[W.id, W]]),
  tokens,
  holdingNames: new Map([['h-eth', 'Ether'], ['h-usdc', 'USD Coin'], ['h-abc', 'Acme Token'], ['h-co', 'Northwind']]),
  ownAddresses: new Map<string, string | null>([[W.address, 'Example Fund I'], ['0xcccc000000000000000000000000000000003333', 'Example Fund II']]),
}

let n = 0
const row = (p: Partial<PlanRow>): PlanRow => ({
  id: `r${++n}`, walletId: 'w1', txHash: '0xhash1', date: '2026-03-01', direction: 'in', units: '1', valueUsd: 100, isFee: false,
  classification: 'buy', status: 'unmatched', tokenId: 'eth', counterparty: null, paysForCompanyId: null, incomeKind: null, ...p,
})

describe('allocate', () => {
  it('splits to the cent and sums exactly', () => {
    const parts = allocate(100, [1, 1, 1])
    expect(parts.reduce((s, p) => s + p, 0)).toBeCloseTo(100, 10)
    expect(parts.sort()).toEqual([33.33, 33.33, 33.34])
  })
  it('splits evenly with no weights', () => {
    expect(allocate(10, [0, 0])).toEqual([5, 5])
  })
})

describe('groupRows', () => {
  it('groups by wallet and hash, a row without a hash alone, oldest first', () => {
    const a = row({ txHash: '0xb', date: '2026-03-02' })
    const b = row({ txHash: '0xb', date: '2026-03-02' })
    const c = row({ txHash: null, date: '2026-03-01' })
    const groups = groupRows([a, b, c])
    expect(groups.map(g => g.length)).toEqual([1, 2])
  })
})

describe('planGroup', () => {
  it('a buy is a purchase for cash', () => {
    const g = planGroup([row({ classification: 'buy', valueUsd: 250 })], ctx)
    expect(g.problem).toBeNull()
    expect(g.lines).toEqual([expect.objectContaining({ kind: 'investment', companyId: 'h-eth', cost: 250, inKind: 0, fee: 0 })])
  })

  it('a swap exits what left and buys what arrived at one total, in kind, and capitalises gas', () => {
    const out = row({ classification: 'swap', direction: 'out', tokenId: 'usdc', units: '1000', valueUsd: 1000 })
    const into = row({ classification: 'swap', direction: 'in', tokenId: 'abc', units: '50', valueUsd: 990 })
    const gas = row({ classification: 'fee', isFee: true, direction: 'out', tokenId: 'eth', units: '0.001', valueUsd: 3 })
    const g = planGroup([out, into, gas], ctx)
    expect(g.problem).toBeNull()
    const proceeds = g.lines.filter(l => l.kind === 'proceeds')
    const inv = g.lines.find(l => l.kind === 'investment')!
    expect(proceeds[0]).toMatchObject({ companyId: 'h-usdc', gross: 1000, inKind: 1000 })
    // What left sets the total; the gas is added to what was acquired and paid in kind with ETH.
    expect(inv).toMatchObject({ companyId: 'h-abc', cost: 1000, fee: 3, inKind: 1003 })
    expect(proceeds[1]).toMatchObject({ companyId: 'h-eth', gross: 3, inKind: 3 })
    // 1360 nets to zero: in-kind out of the exits equals in-kind into the purchase.
    const inKindIn = proceeds.reduce((s, l) => s + (l.kind === 'proceeds' ? l.inKind : 0), 0)
    expect(inKindIn).toBe((inv as any).inKind)
  })

  it('gas with nothing acquired writes the gas token off', () => {
    const sell = row({ classification: 'sell', direction: 'out', tokenId: 'abc', valueUsd: 500 })
    const gas = row({ classification: 'fee', isFee: true, direction: 'out', tokenId: 'eth', units: '0.002', valueUsd: 5 })
    const g = planGroup([sell, gas], ctx)
    expect(g.lines).toEqual([
      expect.objectContaining({ kind: 'proceeds', companyId: 'h-abc', gross: 500, inKind: 0 }),
      expect.objectContaining({ kind: 'proceeds', companyId: 'h-eth', gross: 0, inKind: 0 }),
    ])
  })

  it('income is income in kind, staking unless said otherwise', () => {
    const g = planGroup([row({ classification: 'income', valueUsd: 12.345, incomeKind: 'airdrop', tokenId: 'abc' })], ctx)
    expect(g.lines).toEqual([expect.objectContaining({ kind: 'income', amount: 12.35, incomeKind: 'airdrop' })])
    expect(planGroup([row({ classification: 'income' })], ctx).lines[0]).toMatchObject({ incomeKind: 'staking' })
  })

  it('a payment in tokens for a holding exits the token and buys the holding, in kind', () => {
    const g = planGroup([row({ classification: 'transfer_external', direction: 'out', tokenId: 'usdc', valueUsd: 2000, paysForCompanyId: 'h-co' })], ctx)
    expect(g.lines).toEqual([
      expect.objectContaining({ kind: 'proceeds', companyId: 'h-usdc', gross: 2000, inKind: 2000 }),
      expect.objectContaining({ kind: 'investment', companyId: 'h-co', units: null, cost: 2000, inKind: 2000 }),
    ])
  })

  it('a move between own wallets of one entity writes nothing', () => {
    const g = planGroup([row({ classification: 'transfer_internal', direction: 'out', counterparty: W.address.toUpperCase().replace('0X', '0x') })], ctx)
    expect(g.noEntry).toBe(true)
    expect(g.problem).toBeNull()
  })

  it('stops with a sentence when the books cannot be told', () => {
    expect(planGroup([row({ classification: 'unclassified' })], ctx).problem).toMatch(/not classified/)
    expect(planGroup([row({ tokenId: 'loose' })], ctx).problem).toMatch(/not mapped to a holding/)
    expect(planGroup([row({ valueUsd: null })], ctx).problem).toMatch(/no dollar value/)
    expect(planGroup([row({ classification: 'swap', direction: 'out' })], ctx).problem).toMatch(/only one side/)
    expect(planGroup([row({ classification: 'buy', direction: 'out' })], ctx).problem).toMatch(/movement out/)
    expect(planGroup([row({ classification: 'transfer_external', direction: 'in' })], ctx).problem).toMatch(/from outside the fund/)
    expect(planGroup([row({ classification: 'transfer_external', direction: 'out' })], ctx).problem).toMatch(/which holding it paid for/)
    expect(planGroup([row({ classification: 'other' })], ctx).problem).toMatch(/no rule for the books/)
    expect(planGroup([row({ classification: 'transfer_internal', counterparty: '0xcccc000000000000000000000000000000003333' })], ctx).problem).toMatch(/two entities/)
    expect(planGroup([row({ walletId: 'nowhere' })], ctx).problem).toMatch(/not held by an entity/)
  })

  it('a swap side with no value takes the other side\'s total', () => {
    const out = row({ classification: 'swap', direction: 'out', tokenId: 'usdc', valueUsd: null, units: '10' })
    const into = row({ classification: 'swap', direction: 'in', tokenId: 'abc', valueUsd: 40 })
    const g = planGroup([out, into], ctx)
    expect(g.problem).toBeNull()
    expect(g.lines[0]).toMatchObject({ kind: 'proceeds', gross: 40 })
  })

  it('ignores spam and rows already posted', () => {
    const g = planGroup([row({ classification: 'spam' }), row({ status: 'posted' })], ctx)
    expect(g.problem).toMatch(/Nothing here is waiting/)
  })
})
