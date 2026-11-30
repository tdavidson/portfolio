// Deal-by-deal (American) carry for a vehicle, shared by api/accounting/deal-carry and the deal_carry
// tool. For each company the vehicle holds, invested / realized / remaining value comes from the
// portfolio tracker (the source of truth for exits), and `dealByDealCarry` computes the GP's per-deal
// carry on each deal's gain over its fully-loaded cost (cost basis + its share of fund expenses).

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadCarryTerms } from '@/lib/accounting/carry'
import { loadCapitalPostings } from '@/lib/accounting/capital-source'
import { computeCapitalAccounts } from '@/lib/accounting/capital-account'
import { txnsForVehicle } from '@/lib/accounting/soi'
import { computeSummary } from '@/lib/investments'
import { dealByDealCarry, type DealResult } from '@/lib/accounting/american-carry'
import { roundCents } from '@/lib/accounting/ledger'

export async function loadDealCarry(admin: SupabaseClient, fundId: string, group: string) {
  const terms = await loadCarryTerms(admin, fundId, group)

  const [{ data: txns }, { data: companies }, capital] = await Promise.all([
    admin.from('investment_transactions' as any).select('*').eq('fund_id', fundId),
    admin.from('companies' as any).select('id, name, status').eq('fund_id', fundId),
    // Fund expenses allocated across deals: total the durable managementFees + expenses buckets on
    // the capital accounts (the P&L accounts get zeroed at close, these persist). 0 if not on a ledger.
    loadCapitalPostings(admin, fundId, group).catch(() => null),
  ])

  const allTxns = (txns as any[]) ?? []
  const byCompany = new Map<string, any[]>()
  for (const t of allTxns) {
    const list = byCompany.get(t.company_id) ?? []
    list.push(t)
    byCompany.set(t.company_id, list)
  }

  const deals: DealResult[] = []
  for (const c of ((companies as any[]) ?? [])) {
    const relevant = txnsForVehicle(byCompany.get(c.id) ?? [], group)
    if (!relevant.some(t => t.transaction_type === 'investment' && t.portfolio_group === group)) continue
    const s = computeSummary(relevant, c.status)
    if (s.totalInvested <= 0) continue
    deals.push({
      companyId: c.id,
      name: c.name,
      costBasis: roundCents(s.totalInvested),
      proceeds: roundCents(s.totalRealized),
      remainingValue: roundCents(s.unrealizedValue),
    })
  }

  const totalExpenses = capital
    ? roundCents(-Array.from(computeCapitalAccounts(capital.postings).values()).reduce((sum, a) => sum + a.managementFees + a.expenses, 0))
    : 0

  const result = dealByDealCarry(deals, { carryRate: terms.carryRate, totalExpenses })

  return {
    group,
    kind: terms.kind,
    carryRate: terms.carryRate,
    ...result,
  }
}
