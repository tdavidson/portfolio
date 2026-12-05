// What the close says about wallet accounts: warnings, never blockers. The ledger is the record of
// what moved on chain; the books are what the fund recorded. The close points out where they part:
//
//   - movements in the period not yet posted (or set aside), and
//   - after the entity's cutover, a token holding whose units on the books differ from the units
//     the ledger says its wallets hold.
//
// Before the wallet migrations are pasted the tables are missing; that reads as "no wallet accounts".

import type { SupabaseClient } from '@supabase/supabase-js'
import { decimalSum } from './normalize'

type Admin = SupabaseClient

/** Units a holding carries on the books: what came in with a lot, less what left. */
export function bookUnits(txns: { transaction_type: string; shares_acquired: unknown; investment_cost?: unknown; income_settlement?: unknown }[]): number {
  let units = 0
  for (const t of txns) {
    const n = Math.abs(Number(t.shares_acquired ?? 0)) || 0
    if (t.transaction_type === 'investment') units += n
    else if (t.transaction_type === 'income' && t.income_settlement === 'in_kind') units += n
    else if (t.transaction_type === 'cost_transfer' && Number(t.investment_cost ?? 0) > 0) units += n
    else if (t.transaction_type === 'proceeds') units -= n
  }
  return units
}

/** Where the books and the ledger disagree on units, worded for the close. */
export function unitWarnings(
  holdings: { name: string; ledger: number; books: number; symbols: string[] }[],
  vehicle: string,
  end: string,
): string[] {
  const out: string[] = []
  for (const h of holdings) {
    const diff = h.ledger - h.books
    const scale = Math.max(Math.abs(h.ledger), Math.abs(h.books), 1)
    if (Math.abs(diff) / scale < 1e-6) continue
    const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 8 })
    out.push(`${h.name} (${h.symbols.join(', ')}) on ${vehicle}: the wallets hold ${fmt(h.ledger)} units on ${end}, the books carry ${fmt(h.books)}. `
      + 'Post the wallet movements that explain the difference on the Wallets page, or record what is missing.')
  }
  return out
}

export async function walletLedgerCloseWarnings(admin: Admin, fundId: string, group: string, start: string, end: string): Promise<string[]> {
  const a = admin as any
  const { data: wallets, error } = await a.from('crypto_wallets').select('id').eq('fund_id', fundId).eq('portfolio_group', group).is('company_id', null)
  if (error || !wallets || wallets.length === 0) return []
  const walletIds = (wallets as any[]).map(w => w.id as string)
  const out: string[] = []

  const { data: cut } = await a.from('crypto_cutovers').select('cutover_date').eq('fund_id', fundId).eq('portfolio_group', group).maybeSingle()
  const cutDate: string | null = cut?.cutover_date ?? null

  let q = a.from('crypto_wallet_transactions').select('id', { count: 'exact', head: true })
    .eq('fund_id', fundId).in('wallet_id', walletIds).eq('status', 'unmatched').neq('classification', 'spam').lte('txn_date', end).gte('txn_date', start)
  if (cutDate) q = q.gt('txn_date', cutDate)
  const { count, error: cErr } = await q
  if (!cErr && (count ?? 0) > 0) {
    out.push(`${count} wallet movement${count === 1 ? '' : 's'} on ${group} in this period ${count === 1 ? 'is' : 'are'} not posted or set aside. `
      + 'Post them on the Wallets page so the token holdings match the chain.')
  }
  if (!cutDate || cutDate > end) return out

  // Units per holding, ledger against books.
  const { data: rows } = await a.from('crypto_wallet_transactions').select('token_id, direction, units')
    .eq('fund_id', fundId).in('wallet_id', walletIds).lte('txn_date', end).neq('status', 'ignored').neq('classification', 'spam').not('token_id', 'is', null).limit(100_000)
  const { data: tokens } = await a.from('crypto_tokens').select('id, symbol, company_id, status, valuation').eq('fund_id', fundId)
  const tokenBy = new Map<string, any>(((tokens as any[]) ?? []).map(t => [t.id, t]))
  const parts = new Map<string, string[]>()
  const symbols = new Map<string, Set<string>>()
  for (const r of (rows as any[]) ?? []) {
    const t = tokenBy.get(r.token_id)
    if (!t?.company_id || t.status !== 'active' || t.valuation !== 'units') continue
    parts.set(t.company_id, [...(parts.get(t.company_id) ?? []), r.direction === 'in' ? String(r.units) : `-${r.units}`])
    symbols.set(t.company_id, (symbols.get(t.company_id) ?? new Set()).add(t.symbol))
  }
  const ids = Array.from(parts.keys())
  if (ids.length === 0) return out
  const [{ data: txns }, { data: companies }] = await Promise.all([
    a.from('investment_transactions').select('company_id, transaction_type, shares_acquired, investment_cost, income_settlement')
      .eq('fund_id', fundId).eq('portfolio_group', group).lte('transaction_date', end).in('company_id', ids),
    a.from('companies').select('id, name').in('id', ids),
  ])
  const byCompany = new Map<string, any[]>()
  for (const t of (txns as any[]) ?? []) byCompany.set(t.company_id, [...(byCompany.get(t.company_id) ?? []), t])
  const names = new Map<string, string>(((companies as any[]) ?? []).map(c => [c.id, c.name]))
  out.push(...unitWarnings(ids.map(id => ({
    name: names.get(id) ?? 'A token holding', ledger: Number(decimalSum(parts.get(id)!)), books: bookUnits(byCompany.get(id) ?? []),
    symbols: Array.from(symbols.get(id) ?? []).sort(),
  })), group, end))
  return out
}
