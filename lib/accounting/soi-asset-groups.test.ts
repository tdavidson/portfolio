import { describe, it, expect } from 'vitest'
import { withAssetGroups } from './soi'
import { assetGroupsByHolding } from './statement-package'

// Invented holdings and groups only.
describe('assetGroupsByHolding', () => {
  it('takes the first group by the fund\'s order, active tokens only', () => {
    expect(assetGroupsByHolding([
      { company_id: 'a', status: 'active', crypto_asset_groups: { name: 'Layer 1', sort_order: 2 } },
      { company_id: 'a', status: 'active', crypto_asset_groups: { name: 'Stablecoins', sort_order: 1 } },
      { company_id: 'b', status: 'spam', crypto_asset_groups: { name: 'DeFi', sort_order: 0 } },
      { company_id: null, crypto_asset_groups: { name: 'DeFi', sort_order: 0 } },
    ])).toEqual({ a: 'Stablecoins' })
  })
})

describe('withAssetGroups', () => {
  const soi = {
    netAssets: 1000,
    rows: [
      { name: 'Acme Token', companyId: 'a', holdingType: 'crypto' as const, cost: 100, fairValue: 300 },
      { name: 'Northwind Coin', companyId: 'b', holdingType: 'crypto' as const, cost: 50, fairValue: 100 },
      { name: 'Loose Token', companyId: 'c', holdingType: 'crypto' as const, cost: 10, fairValue: 20 },
      { name: 'Example Co', companyId: 'd', holdingType: 'company' as const, cost: 200, fairValue: 200 },
    ],
  }
  it('labels token rows and subtotals them by group, ungrouped last', () => {
    const out = withAssetGroups(soi, { a: 'Layer 1', b: 'Layer 1' })
    expect(out.byAssetGroup).toEqual([
      { name: 'Layer 1', cost: 150, fairValue: 400, pctOfNetAssets: 0.4 },
      { name: 'Ungrouped', cost: 10, fairValue: 20, pctOfNetAssets: 0.02 },
    ])
    expect((out.rows[0] as any).assetGroup).toBe('Layer 1')
    expect((out.rows[3] as any).assetGroup).toBeUndefined()
  })
  it('leaves the schedule alone when nothing is grouped', () => {
    expect(withAssetGroups(soi, {})).toBe(soi)
  })
})
