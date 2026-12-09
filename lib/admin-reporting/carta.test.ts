import { describe, expect, it, vi } from 'vitest'
import { cartaFigures, cartaQueries, cartaReference, cartaReferenceQueries, parseCartaRows } from './carta'
vi.mock('@/lib/mcp-client/connections', () => ({ getMcpServerForUser: vi.fn() }))
vi.mock('@/lib/mcp-client/tools', () => ({ callMcpTool: vi.fn() }))

import { cartaFigures, cartaQueries, parseCartaRows } from './carta'
import { cleanAdminFigures, type AdminFigures } from './figures'
import { positionsFromCsv } from './csv'

const FUND = '11111111-2222-3333-4444-555555555555'

describe('cartaQueries', () => {
  it('builds both queries for one fund and date', () => {
    const q = cartaQueries(FUND, '2026-06-30')
    expect(q.positions).toContain(`fund_id = '${FUND}'`)
    expect(q.positions).toContain(`month_end_date = '2026-06-30'`)
    expect(q.fund).toContain(`fund_uuid = '${FUND}'`)
    expect(q.carry).toContain(`effective_date <= '2026-06-30'`)
  })
  it('lets nothing but a UUID and a date into the SQL', () => {
    expect(() => cartaQueries("x' or 1=1 --", '2026-06-30')).toThrow(/UUID/)
    expect(() => cartaQueries(FUND, "2026-06-30' --")).toThrow(/date/)
  })
})

describe('parseCartaRows', () => {
  const ndjson = 'total_rows: 2 | truncated: false\n\n{"PARTNER_UUID":"p-1","PARTNER_NAME":"Jane Doe"}\n{"PARTNER_UUID":"p-2","PARTNER_NAME":"Acme LLC"}'
  it('reads ndjson rows after the header, lower-casing columns', () => {
    expect(parseCartaRows(ndjson)).toEqual([{ partner_uuid: 'p-1', partner_name: 'Jane Doe' }, { partner_uuid: 'p-2', partner_name: 'Acme LLC' }])
  })
  it('unwraps a {"result": ...} reply', () => {
    expect(parseCartaRows(JSON.stringify({ result: ndjson }))).toHaveLength(2)
  })
})

describe('cartaFigures', () => {
  it('shapes a pull that cleans as stated, reading the IRR as a percent', () => {
    const input = cartaFigures('2026-06-30', [{
      partner_uuid: 'p-1', partner_name: 'Jane Doe', cumulative_total_commitment: '100000', cumulative_total_contributions: '50000',
      cumulative_total_distributions: '0', ending_total_nav: '60000',
    }], [{ net_lp_irr: 0.5, lp_tvpi: 1.2, lp_dpi: 0 }])
    const f = cleanAdminFigures(input) as AdminFigures
    expect(f.source).toBe('Carta')
    // 0.5 from Carta means 0.5%, not 50%.
    expect(f.fund.irr).toBeCloseTo(0.005)
    expect(f.positions[0]).toMatchObject({ externalId: 'p-1', paidIn: 50_000, nav: 60_000 })
  })
  it('carries each partner\'s stated carried interest where Carta has one', () => {
    const input = cartaFigures('2026-06-30', [
      { partner_uuid: 'gp', partner_name: 'Example GP LLC', cumulative_total_commitment: 1000, cumulative_total_contributions: 1000, cumulative_total_distributions: 500, ending_total_nav: 4000 },
      { partner_uuid: 'p-1', partner_name: 'Jane Doe', cumulative_total_commitment: 100_000, cumulative_total_contributions: 100_000, cumulative_total_distributions: 0, ending_total_nav: 90_000 },
    ], [], [{ partner_uuid: 'gp', carried_interest: 3_000 }])
    const f = cleanAdminFigures(input) as AdminFigures
    expect(f.positions[0].carriedInterest).toBe(3_000)
    expect(f.positions[1].carriedInterest).toBeUndefined()
  })
})

describe('positionsFromCsv', () => {
  it('reads the named columns and skips a total row', () => {
    const csv = 'Partner Name,Partner ID,Commitment,Paid-in Capital,Distributions,NAV\n"Doe, Jane",p-1,"100,000",50000,0,60000\nTotal,,100000,50000,0,60000\n'
    expect(positionsFromCsv(csv)).toEqual([{ name: 'Doe, Jane', external_id: 'p-1', commitment: '100,000', paid_in: '50000', distributions: '0', nav: '60000' }])
  })
  it('says which column is missing', () => {
    expect(positionsFromCsv('Name,Commitment\nJane,1\n')).toMatch(/paid-in, distributions, nav/)
  })
})

describe('fund administrators', () => {
  it('reads any number of administrator servers from the setting, ignoring bad entries', async () => {
    const { fundAdminServers } = await import('@/lib/mcp-client/servers')
    const servers = fundAdminServers(JSON.stringify([
      { id: 'carta', name: 'Carta', url: 'https://mcp.carta.example/mcp', adapter: 'carta' },
      { id: 'acme-admin', name: 'Acme Fund Services', url: 'https://mcp.acme.example/mcp' },
      { id: 'insecure', name: 'Plain', url: 'http://mcp.plain.example/mcp' },
      { id: 'specter', name: 'Taken', url: 'https://x.example/mcp' },
      { id: 'acme-admin', name: 'Again', url: 'https://y.example/mcp' },
    ]))
    expect(servers.map(s => [s.id, s.kind, s.adapter ?? null])).toEqual([
      ['carta', 'fund_admin', 'carta'],
      ['acme-admin', 'fund_admin', null],
    ])
    expect(fundAdminServers('not json')).toEqual([])
  })

  it('has a built-in pull only where a server names a known adapter', async () => {
    const { adapterFor } = await import('./adapters')
    expect(adapterFor({ id: 'x', name: 'X', url: 'https://x.example', description: '', usedFor: '', kind: 'fund_admin', adapter: 'carta' })?.name).toBe('Carta')
    expect(adapterFor({ id: 'y', name: 'Y', url: 'https://y.example', description: '', usedFor: '', kind: 'fund_admin' })).toBeNull()
  })
})

describe("Carta's cash and schedule of investments", () => {
  const FUND = '11111111-2222-3333-4444-555555555555'

  it('reads the investment row in effect on the date and the bank accounts through it', () => {
    const q = cartaReferenceQueries(FUND, '2026-09-30')
    expect(q.soi).toContain("effective_date <= '2026-09-30'")
    expect(q.soi).toContain("next_effective_date > '2026-09-30'")
    expect(q.cash).toContain('account_type >= 1000 and account_type < 1100')
    expect(() => cartaReferenceQueries("x' or 1=1 --", '2026-09-30')).toThrow()
  })

  it('totals the holdings it still holds, and keeps the cash', () => {
    const r = cartaReference('2026-09-30',
      [{ issuer_name: 'Acme', cost: '100000', fair_value: '250000.555' }, { issuer_name: 'Sold Co', cost: 0, fair_value: 0 }, { issuer_name: 'Northwind', cost: 50000, fair_value: 0 }],
      [{ cash: '12345.678' }])
    expect(r.holdings.map(h => h.name)).toEqual(['Acme', 'Northwind'])
    expect(r).toMatchObject({ cash: 12345.68, investments_cost: 150000, investments_value: 250000.56 })
  })
})
