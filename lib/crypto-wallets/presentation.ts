// How the statements present token holdings, both switches off by default:
//
//   - fund_settings.digital_assets_line: digital-asset holdings' investment accounts (cost,
//     unrealized, FX) show on the balance sheet as one "Digital assets, at fair value" line instead
//     of inside the investment lines.
//   - crypto_asset_groups.cash_equivalent: holdings whose tokens are in such a group (stablecoins)
//     show as "Cash equivalents (stablecoins)". They stay on the schedule of investments, under
//     their group, so the schedule still ties to the ledger.
//
// Presentation only: nothing is posted differently, so turning either off restores the old lines.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { HoldingLines } from '@/lib/accounting/statements'

export const DIGITAL_ASSETS_LINE = { code: '1105', name: 'Digital assets, at fair value' }
export const STABLECOIN_LINE = { code: '1010', name: 'Cash equivalents (stablecoins)' }

/** Pure: the holding lines from the holdings' types, the cash-equivalent holdings and the switch. */
export function holdingLines(
  companies: { id: string; holding_type?: string | null }[],
  cashEquivalent: Set<string>,
  digitalAssetsLine: boolean,
): HoldingLines {
  const out: HoldingLines = {}
  for (const c of companies) {
    if (cashEquivalent.has(c.id)) out[c.id] = STABLECOIN_LINE
    else if (digitalAssetsLine && c.holding_type === 'crypto') out[c.id] = DIGITAL_ASSETS_LINE
  }
  // A cash-equivalent token mapped to a holding not in the list (another kind) still gets its line.
  for (const id of Array.from(cashEquivalent)) out[id] ??= STABLECOIN_LINE
  return out
}

/** Holdings whose every active token is in a cash-equivalent group. Missing tables or columns read as none. */
export function cashEquivalentHoldings(tokens: { company_id: string | null; status?: string | null; crypto_asset_groups?: { cash_equivalent?: boolean | null } | null }[]): Set<string> {
  const all = new Map<string, boolean>()
  for (const t of tokens) {
    if (!t.company_id || (t.status && t.status !== 'active')) continue
    const cash = t.crypto_asset_groups?.cash_equivalent === true
    all.set(t.company_id, (all.get(t.company_id) ?? true) && cash)
  }
  return new Set(Array.from(all.entries()).filter(([, v]) => v).map(([k]) => k))
}

/** Read the switch and the groups, and build the lines for a fund. Any failed read gives no lines. */
export async function loadHoldingLines(admin: SupabaseClient, fundId: string, companies?: { id: string; holding_type?: string | null }[]): Promise<HoldingLines> {
  const a = admin as any
  const [settings, tokens, comps] = await Promise.all([
    a.from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle(),
    a.from('crypto_tokens').select('company_id, status, crypto_asset_groups(cash_equivalent)').eq('fund_id', fundId).not('company_id', 'is', null).limit(20_000),
    companies ? Promise.resolve({ data: companies }) : a.from('companies').select('id, holding_type').eq('fund_id', fundId),
  ])
  const line = settings?.data?.digital_assets_line === true
  const cash = tokens?.error ? new Set<string>() : cashEquivalentHoldings((tokens?.data as any[]) ?? [])
  if (!line && cash.size === 0) return {}
  return holdingLines(((comps?.data as any[]) ?? []), cash, line)
}

// ---------------------------------------------------------------------------
// Stablecoin allocations: own use versus held for something else
// ---------------------------------------------------------------------------

export const STABLECOIN_OWN_USE_LINE = { code: '1010', name: 'Cash equivalents (stablecoins), own use' }
export const STABLECOIN_ALLOCATED_LINE = { code: '1011', name: 'Cash equivalents (stablecoins), allocated to investments' }

/** One allocation open on the balance sheet date (crypto_stablecoin_allocations), at face. */
export interface StablecoinAllocation {
  id?: string
  amount: number
  purpose: string
  forCompanyId?: string | null
  forName?: string | null
}

/** What the balance sheet says about its stablecoins once allocations are applied. */
export interface StablecoinSplit {
  /** The stablecoin line before the split. */
  total: number
  /** Shown on the allocated line: the allocations, capped at the stablecoins there are. */
  allocated: number
  ownUse: number
  allocations: StablecoinAllocation[]
  /** Allocations beyond the stablecoins on the books: not shown on any line, and worth a look. */
  unbacked: number
}

type Row = { code: string; name: string; amount: number }
const cents = (n: number) => Math.round(n * 100) / 100

/**
 * Pure: split the "Cash equivalents (stablecoins)" row into own use and allocated. With no
 * allocations the rows come back unchanged and the split is null, so a fund that never allocates
 * sees the same balance sheet as before. The total is never changed: the allocated line is capped
 * at the stablecoin balance, and anything beyond it is reported as unbacked.
 */
export function splitStablecoinRows(rows: Row[], allocations: StablecoinAllocation[]): { rows: Row[]; split: StablecoinSplit | null } {
  if (allocations.length === 0) return { rows, split: null }
  const i = rows.findIndex(r => r.code === STABLECOIN_LINE.code && r.name === STABLECOIN_LINE.name)
  const total = i >= 0 ? rows[i].amount : 0
  const wanted = cents(allocations.reduce((a, b) => a + b.amount, 0))
  const allocated = cents(Math.max(0, Math.min(wanted, total)))
  const ownUse = cents(total - allocated)
  const split: StablecoinSplit = { total, allocated, ownUse, allocations, unbacked: cents(wanted - allocated) }
  if (i < 0 || allocated === 0) return { rows, split }
  const out = rows.slice()
  out.splice(i, 1, { ...STABLECOIN_OWN_USE_LINE, amount: ownUse }, { ...STABLECOIN_ALLOCATED_LINE, amount: allocated })
  return { rows: out, split }
}

/** Pure: the allocations open on a date (allocated on or before it, not yet released). Null = today. */
export function allocationsOpenOn<T extends { allocated_on: string; released_on: string | null }>(rows: T[], asOf: string | null | undefined): T[] {
  const d = asOf ?? new Date().toISOString().slice(0, 10)
  return rows.filter(r => r.allocated_on <= d && (r.released_on === null || r.released_on > d))
}

/** An entity's allocations, all dates, with the name of the holding each is for. Any failed read gives none. */
export async function loadStablecoinAllocations(admin: SupabaseClient, fundId: string, group?: string | null): Promise<AllocationRow[]> {
  let q = (admin as any).from('crypto_stablecoin_allocations')
    .select('id, portfolio_group, amount, purpose, for_company_id, allocated_on, released_on, notes, companies:for_company_id(name)')
    .eq('fund_id', fundId)
    .order('allocated_on', { ascending: true })
    .limit(5000)
  if (group) q = q.eq('portfolio_group', group)
  const { data, error } = await q
  if (error) return []
  return ((data as any[]) ?? []).map(allocationFromRow)
}

export interface AllocationRow {
  id: string
  portfolio_group: string
  amount: number
  purpose: string
  for_company_id: string | null
  for_name: string | null
  allocated_on: string
  released_on: string | null
  notes: string | null
}

export function allocationFromRow(r: any): AllocationRow {
  return {
    id: r.id, portfolio_group: r.portfolio_group, amount: Number(r.amount), purpose: r.purpose,
    for_company_id: r.for_company_id ?? null, for_name: r.companies?.name ?? null,
    allocated_on: r.allocated_on, released_on: r.released_on ?? null, notes: r.notes ?? null,
  }
}

/** The allocations to hand balanceSheet for a date. */
export function balanceSheetAllocations(rows: AllocationRow[], asOf: string | null | undefined): StablecoinAllocation[] {
  return allocationsOpenOn(rows, asOf).map(r => ({ id: r.id, amount: r.amount, purpose: r.purpose, forCompanyId: r.for_company_id, forName: r.for_name }))
}
