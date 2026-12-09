import { describe, expect, it } from 'vitest'
import { DIGITAL_ASSETS_LINE, STABLECOIN_ALLOCATED_LINE, STABLECOIN_LINE, STABLECOIN_OWN_USE_LINE, allocationsOpenOn, cashEquivalentHoldings, holdingLines, splitStablecoinRows } from './presentation'
import { balanceSheet } from '@/lib/accounting/statements'

describe('cashEquivalentHoldings', () => {
  it('needs every active token of a holding in a cash-equivalent group', () => {
    const set = cashEquivalentHoldings([
      { company_id: 'h1', status: 'active', crypto_asset_groups: { cash_equivalent: true } },
      { company_id: 'h1', status: 'active', crypto_asset_groups: { cash_equivalent: true } },
      { company_id: 'h2', status: 'active', crypto_asset_groups: { cash_equivalent: true } },
      { company_id: 'h2', status: 'active', crypto_asset_groups: null },
      { company_id: 'h3', status: 'spam', crypto_asset_groups: null },
      { company_id: 'h3', status: 'active', crypto_asset_groups: { cash_equivalent: true } },
    ])
    expect(Array.from(set).sort()).toEqual(['h1', 'h3'])
  })
})

describe('holdingLines', () => {
  const companies = [{ id: 'c1', holding_type: 'company' }, { id: 'd1', holding_type: 'crypto' }, { id: 's1', holding_type: 'crypto' }]
  it('is empty with both switches off', () => {
    expect(holdingLines(companies, new Set(), false)).toEqual({})
  })
  it('gives stablecoins their line whatever the switch, and digital assets theirs only when on', () => {
    expect(holdingLines(companies, new Set(['s1']), false)).toEqual({ s1: STABLECOIN_LINE })
    expect(holdingLines(companies, new Set(['s1']), true)).toEqual({ s1: STABLECOIN_LINE, d1: DIGITAL_ASSETS_LINE })
  })
})

describe('balanceSheet with holding lines', () => {
  const acct = (id: string, code: string, name: string, type: 'asset' | 'equity', companyId: string | null = null) =>
    ({ id, fundId: 'f', code, name, type, companyId })
  const accounts = [
    acct('cash', '1000', 'Cash', 'asset'),
    acct('cost-c', '1100-c1', 'Investment — Acme', 'asset', 'c1'),
    acct('cost-d', '1100-d1', 'Investment — Token A', 'asset', 'd1'),
    acct('unr-d', '1200-d1', 'Unrealized — Token A', 'asset', 'd1'),
    acct('cap', '3000', "Partners' capital", 'equity'),
  ]
  const postings = [
    { accountId: 'cash', amount: 100, currency: 'USD' },
    { accountId: 'cost-c', amount: 500, currency: 'USD' },
    { accountId: 'cost-d', amount: 300, currency: 'USD' },
    { accountId: 'unr-d', amount: 50, currency: 'USD' },
    { accountId: 'cap', amount: -950, currency: 'USD' },
  ]
  it('moves a holding\'s cost and unrealized onto its own line and keeps the total', () => {
    const plain = balanceSheet(accounts as any, postings)
    const shown = balanceSheet(accounts as any, postings, { holdingLines: { d1: DIGITAL_ASSETS_LINE } })
    expect(shown.assets.total).toBe(plain.assets.total)
    expect(shown.assets.rows.find(r => r.name === DIGITAL_ASSETS_LINE.name)?.amount).toBe(350)
    expect(shown.assets.rows.some(r => r.name.includes('Token A'))).toBe(false)
    expect(shown.check).toBe(0)
  })
})

describe('stablecoin allocations', () => {
  const rows = [
    { code: '1000', name: 'Cash', amount: 100 },
    { code: STABLECOIN_LINE.code, name: STABLECOIN_LINE.name, amount: 80_000 },
    { code: '1100', name: 'Investments', amount: 500 },
  ]
  it('leaves the rows alone when nothing is allocated', () => {
    expect(splitStablecoinRows(rows, [])).toEqual({ rows, split: null })
  })
  it('splits the stablecoin line into own use and allocated, keeping the total', () => {
    const { rows: out, split } = splitStablecoinRows(rows, [{ amount: 60_000, purpose: 'Proceeds held for Example Fund I' }])
    expect(out.map(r => [r.code, r.amount])).toEqual([['1000', 100], ['1010', 20_000], ['1011', 60_000], ['1100', 500]])
    expect(out[1].name).toBe(STABLECOIN_OWN_USE_LINE.name)
    expect(out[2].name).toBe(STABLECOIN_ALLOCATED_LINE.name)
    expect(split).toMatchObject({ total: 80_000, allocated: 60_000, ownUse: 20_000, unbacked: 0 })
  })
  it('caps the allocated line at the stablecoins there are and reports the rest as unbacked', () => {
    const { rows: out, split } = splitStablecoinRows(rows, [{ amount: 50_000, purpose: 'a' }, { amount: 40_000, purpose: 'b' }])
    expect(out.find(r => r.code === '1011')?.amount).toBe(80_000)
    expect(out.find(r => r.code === '1010')?.amount).toBe(0)
    expect(split).toMatchObject({ allocated: 80_000, ownUse: 0, unbacked: 10_000 })
  })
  it('reports every allocation as unbacked when there is no stablecoin line', () => {
    const plain = rows.filter(r => r.code !== STABLECOIN_LINE.code)
    const { rows: out, split } = splitStablecoinRows(plain, [{ amount: 1_000, purpose: 'a' }])
    expect(out).toEqual(plain)
    expect(split).toMatchObject({ total: 0, allocated: 0, unbacked: 1_000 })
  })
  it('keeps the allocations open on a date: on or after allocated_on, before released_on', () => {
    const all = [
      { id: 'a', allocated_on: '2026-01-08', released_on: null },
      { id: 'b', allocated_on: '2026-03-01', released_on: '2026-06-30' },
      { id: 'c', allocated_on: '2026-10-01', released_on: null },
    ]
    expect(allocationsOpenOn(all, '2026-06-29').map(r => r.id)).toEqual(['a', 'b'])
    expect(allocationsOpenOn(all, '2026-06-30').map(r => r.id)).toEqual(['a'])
    expect(allocationsOpenOn(all, '2026-01-07')).toEqual([])
  })
  it('splits the balance sheet line through balanceSheet, and the sheet still balances', () => {
    const acct = (id: string, code: string, name: string, type: 'asset' | 'equity', companyId: string | null = null) =>
      ({ id, fundId: 'f', code, name, type, companyId })
    const accounts = [acct('cash', '1000', 'Cash', 'asset'), acct('cost-s', '1100-s1', 'Investment — Stable A', 'asset', 's1'), acct('cap', '3000', "Partners' capital", 'equity')]
    const postings = [
      { accountId: 'cash', amount: 100, currency: 'USD' },
      { accountId: 'cost-s', amount: 900, currency: 'USD' },
      { accountId: 'cap', amount: -1000, currency: 'USD' },
    ]
    const bs = balanceSheet(accounts as any, postings, { holdingLines: { s1: STABLECOIN_LINE }, stablecoinAllocations: [{ amount: 400, purpose: 'Held for a call' }] })
    expect(bs.assets.rows.map(r => [r.code, r.amount])).toEqual([['1000', 100], ['1010', 500], ['1011', 400]])
    expect(bs.assets.total).toBe(1000)
    expect(bs.check).toBe(0)
    expect(bs.stablecoins).toMatchObject({ allocated: 400, ownUse: 500 })
    expect(balanceSheet(accounts as any, postings, { holdingLines: { s1: STABLECOIN_LINE } }).stablecoins).toBeUndefined()
  })
})
