import { describe, expect, it } from 'vitest'
import { DIGITAL_ASSETS_LINE, STABLECOIN_LINE, cashEquivalentHoldings, holdingLines } from './presentation'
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
