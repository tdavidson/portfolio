import { describe, it, expect } from 'vitest'
import { memoryAdmin } from '../../tests/helpers/memory-admin'
import type { ChartAccount } from '@/lib/accounting/investment-accounts'
import { computeSummary } from '@/lib/investments'
import type { InvestmentTransaction } from '@/lib/types/database'
import { convertToBasisReclass, readBasisReclass } from './basis-reclass'

const A = (id: string, code: string, type: string, subtype: string | null, companyId: string | null = null): ChartAccount =>
  ({ id, code, type, subtype, companyId })
const chart: ChartAccount[] = [
  A('cash', '1000', 'asset', 'cash'),
  A('a1100', '1100-aaaa', 'asset', 'investment', 'co-a'),
  A('a1200', '1200-aaaa', 'asset', 'unrealized', 'co-a'),
  A('a4000', '4000-aaaa', 'income', 'realized_gain', 'co-a'),
  A('b1100', '1100-bbbb', 'asset', 'investment', 'co-b'),
  A('re', '3900', 'equity', 'retained_earnings'),
  A('p4000', '4000', 'income', 'realized_gain'),
  A('esc', '1350', 'asset', 'receivable'),
]
const L = (accountId: string, amount: number) => ({ accountId, amount })

describe('reading a basis reclass', () => {
  it('a credit to one holding\'s cost against retained earnings is a reclass', () => {
    expect(readBasisReclass([L('re', 5_000), L('a1100', -5_000)], chart)).toEqual({ companyId: 'co-a', amount: 5_000 })
  })

  it('cash, a gain, escrow, a mark, a second holding or a net debit are not', () => {
    expect(readBasisReclass([L('cash', 5_000), L('a1100', -5_000)], chart)).toBeNull()
    expect(readBasisReclass([L('re', 5_000), L('a1100', -4_000), L('p4000', -1_000)], chart)).toBeNull()
    expect(readBasisReclass([L('re', 5_000), L('a1100', -4_000), L('a4000', -1_000)], chart)).toBeNull()
    expect(readBasisReclass([L('esc', 5_000), L('a1100', -5_000)], chart)).toBeNull()
    expect(readBasisReclass([L('re', 5_000), L('a1100', -5_000), L('a1200', 1_000), L('re', -1_000)], chart)).toBeNull()
    expect(readBasisReclass([L('b1100', 5_000), L('a1100', -5_000)], chart)).toBeNull()
    expect(readBasisReclass([L('a1100', 5_000), L('re', -5_000)], chart)).toBeNull()
  })
})

describe('converting a reclass read as an exit', () => {
  const setup = (extra: Record<string, any[]> = {}) => memoryAdmin({
    fund_vehicles: [{ id: 'v1', fund_id: 'f', name: 'Example Fund I', kind: 'fund', aliases: [] }],
    fiscal_periods: [],
    chart_of_accounts: [
      { id: 'a1100', fund_id: 'f', vehicle_id: 'v1', code: '1100-aaaa', type: 'asset', subtype: 'investment', company_id: 'co-a' },
      { id: 'cash', fund_id: 'f', vehicle_id: 'v1', code: '1000', type: 'asset', subtype: 'cash', company_id: null },
      { id: 'p4000', fund_id: 'f', vehicle_id: 'v1', code: '4000', type: 'income', subtype: 'realized_gain', company_id: null },
      { id: 're', fund_id: 'f', vehicle_id: 'v1', code: '3900', type: 'equity', subtype: 'retained_earnings', company_id: null },
    ],
    companies: [{ id: 'co-a', fund_id: 'f', name: 'Acme' }],
    journal_entries: [
      { id: 'e-sale', fund_id: 'f', book: 'actual', status: 'posted', entry_date: '2023-06-30', vehicle_id: 'v1', memo: 'Distribution' },
      { id: 'e-rc', fund_id: 'f', book: 'actual', status: 'posted', entry_date: '2024-12-31', vehicle_id: 'v1', memo: 'Year-end reclass' },
    ],
    journal_postings: [
      // 11,000 received on 10,000 of basis: 1,000 booked as a gain...
      { id: 'p1', journal_entry_id: 'e-sale', account_id: 'cash', amount: 11_000 },
      { id: 'p2', journal_entry_id: 'e-sale', account_id: 'a1100', amount: -10_000 },
      { id: 'p3', journal_entry_id: 'e-sale', account_id: 'p4000', amount: -1_000 },
      // ...later reclassed as return of capital against retained earnings.
      { id: 'p4', journal_entry_id: 'e-rc', account_id: 're', amount: 1_000 },
      { id: 'p5', journal_entry_id: 'e-rc', account_id: 'a1100', amount: -1_000 },
    ],
    investment_transactions: [
      { id: 't-inv', fund_id: 'f', company_id: 'co-a', transaction_type: 'investment', investment_cost: 50_000, portfolio_group: 'Example Fund I', transaction_date: '2022-01-01' },
      { id: 't-sale', fund_id: 'f', company_id: 'co-a', transaction_type: 'proceeds', cost_basis_exited: 10_000, proceeds_received: 11_000, adopted_entry_id: 'e-sale', portfolio_group: 'Example Fund I', transaction_date: '2023-06-30' },
      { id: 't-rc', fund_id: 'f', company_id: 'co-a', transaction_type: 'proceeds', cost_basis_exited: 1_000, proceeds_received: 1_000, adopted_entry_id: 'e-rc', portfolio_group: 'Example Fund I', transaction_date: '2024-12-31' },
    ],
    fund_nav_statements: [],
    fund_capital_events: [],
    ...extra,
  })
  const who = { fundId: 'f', userId: null, vehicleNames: null }

  it('zeroes the proceeds, keeps the basis, and leaves the journal unchanged', async () => {
    const m = setup()
    const journal = JSON.parse(JSON.stringify([m.tables.journal_entries, m.tables.journal_postings]))
    const r = await convertToBasisReclass(m.admin as any, who, 'e-rc')
    expect(r.ok).toBe(true)
    expect([m.tables.journal_entries, m.tables.journal_postings]).toEqual(journal)
    const row: any = m.tables.investment_transactions.find((t: any) => t.id === 't-rc')
    expect(row.proceeds_received).toBe(0)
    expect(row.cost_basis_exited).toBe(1_000)
    expect((m.tables.investment_transactions.find((t: any) => t.id === 't-sale') as any).proceeds_received).toBe(11_000)
  })

  it('the holding then reports only the cash received, and cost recovered with no net gain', async () => {
    const m = setup()
    await convertToBasisReclass(m.admin as any, who, 'e-rc')
    const s = computeSummary(m.tables.investment_transactions as InvestmentTransaction[], 'active', new Date('2026-01-01'))
    expect(s.totalRealized).toBe(11_000)
    expect(s.unrealizedValue).toBe(39_000)
  })

  it('a dry run writes nothing', async () => {
    const m = setup()
    const before = JSON.parse(JSON.stringify(m.tables.investment_transactions))
    const r = await convertToBasisReclass(m.admin as any, who, 'e-rc', { dryRun: true })
    expect(r.ok && [r.value.amount, r.value.proceedsBefore]).toEqual([1_000, 1_000])
    expect(m.tables.investment_transactions).toEqual(before)
  })

  it('refuses a real exit, a second run, and a row the fund register books', async () => {
    const m = setup()
    expect((await convertToBasisReclass(m.admin as any, who, 'e-sale')).ok).toBe(false)
    await convertToBasisReclass(m.admin as any, who, 'e-rc')
    const again = await convertToBasisReclass(m.admin as any, who, 'e-rc')
    expect(!again.ok && again.error).toMatch(/already a basis reclass/)

    const linked = setup({ fund_capital_events: [{ id: 'ev', fund_id: 'f', investment_transaction_id: 't-rc' }] })
    const refused = await convertToBasisReclass(linked.admin as any, who, 'e-rc')
    expect(!refused.ok && refused.error).toMatch(/fund register/)
  })
})
