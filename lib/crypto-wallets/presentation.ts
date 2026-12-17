// How the statements present token holdings, both switches off by default:
//
//   - fund_settings.digital_assets_line: digital-asset holdings' investment accounts (cost,
//     unrealized, FX) show on the balance sheet as one "Digital assets, at fair value" line instead
//     of inside the investment lines.
//   - crypto_asset_groups.cash_equivalent: holdings whose tokens are in such a group (stablecoins)
//     show as "Cash equivalents (stablecoins)". They stay on the schedule of investments, under
//     their group, so the schedule still ties to the ledger. Open stablecoin allocations split
//     both the balance sheet line (own use / allocated) and the schedule rows (own use / held for).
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

// ---------------------------------------------------------------------------
// The same split on the schedule of investments
// ---------------------------------------------------------------------------

/** The fields of a schedule row this split reads and writes; every other field rides along. */
type SoiLikeRow = {
  name: string
  companyId?: string
  holdingType?: 'company' | 'fund' | 'crypto'
  cost: number
  fairValue: number
  pctOfNetAssets: number
  shares?: number | null
  unrealized?: number
  distributions?: number
  totalValue?: number
  ledgerCost?: number
  ledgerFairValue?: number
}

/** What a split row is held for. Absent on every row the split did not touch. */
export interface StablecoinRowAllocation {
  kind: 'own_use' | 'allocated'
  purpose?: string
  forCompanyId?: string | null
  forName?: string | null
}

/**
 * Pure: split the stablecoin holdings' schedule rows the way the balance sheet splits its
 * stablecoin line. Each open allocation takes its amount, at face, out of the stablecoin rows
 * (largest first) and becomes a row of its own named for what it is held for; what is left of each
 * row is its own-use row. Cost, units, unrealized and the ledger figures follow the value taken, so
 * every subtotal and the ledger tie-out are unchanged; flows (invested, distributions) stay on the
 * own-use row. No allocations, or no stablecoin rows, returns the schedule unchanged.
 */
export function splitStablecoinSoiRows<R extends SoiLikeRow>(
  rows: R[],
  stablecoinHoldings: Set<string>,
  allocations: StablecoinAllocation[],
): (R & { stablecoinAllocation?: StablecoinRowAllocation })[] {
  if (allocations.length === 0 || stablecoinHoldings.size === 0) return rows
  const isStable = (r: R) => r.holdingType === 'crypto' && !!r.companyId && stablecoinHoldings.has(r.companyId) && r.fairValue > 0
  const order = rows.map((r, i) => ({ r, i })).filter(x => isStable(x.r)).sort((a, b) => b.r.fairValue - a.r.fairValue)
  if (order.length === 0) return rows

  // How much of each allocation each stablecoin row gives, largest rows first.
  const left = new Map(order.map(x => [x.i, x.r.fairValue]))
  const taken = new Map<number, { a: StablecoinAllocation; amount: number }[]>()
  for (const a of allocations) {
    let want = cents(a.amount)
    for (const x of order) {
      if (want <= 0) break
      const avail = left.get(x.i) ?? 0
      const part = cents(Math.min(avail, want))
      if (part <= 0) continue
      left.set(x.i, cents(avail - part))
      want = cents(want - part)
      taken.set(x.i, [...(taken.get(x.i) ?? []), { a, amount: part }])
    }
  }
  if (taken.size === 0) return rows

  const share = (n: number | undefined | null, f: number) => (n == null ? n : n * f)
  const out: (R & { stablecoinAllocation?: StablecoinRowAllocation })[] = []
  rows.forEach((r, i) => {
    const parts = taken.get(i)
    if (!parts) { out.push(r); return }
    const pieces: (R & { stablecoinAllocation?: StablecoinRowAllocation })[] = []
    let used = { cost: 0, pct: 0, shares: 0, unrealized: 0, ledgerCost: 0, ledgerFairValue: 0, fairValue: 0 }
    for (const p of parts) {
      const f = p.amount / r.fairValue
      const piece = {
        ...r,
        name: `${r.name}, held for ${p.a.forName ?? p.a.purpose}`,
        cost: cents(r.cost * f),
        fairValue: p.amount,
        pctOfNetAssets: Math.round(r.pctOfNetAssets * f * 1e6) / 1e6,
        ...(r.shares != null ? { shares: share(r.shares, f) } : {}),
        ...(r.unrealized != null ? { unrealized: cents(r.unrealized * f) } : {}),
        ...(r.ledgerCost != null ? { ledgerCost: cents(r.ledgerCost * f) } : {}),
        ...(r.ledgerFairValue != null ? { ledgerFairValue: cents(r.ledgerFairValue * f) } : {}),
        stablecoinAllocation: { kind: 'allocated', purpose: p.a.purpose, forCompanyId: p.a.forCompanyId ?? null, forName: p.a.forName ?? null },
      } as R & { stablecoinAllocation?: StablecoinRowAllocation }
      // Flows belong to the holding, not to a slice of its balance.
      delete (piece as any).invested
      delete (piece as any).investedNew
      delete (piece as any).investedFollowOn
      delete (piece as any).distributions
      delete (piece as any).totalValue
      delete (piece as any).moic
      used = {
        cost: used.cost + piece.cost, pct: used.pct + piece.pctOfNetAssets,
        shares: used.shares + (piece.shares ?? 0), unrealized: used.unrealized + (piece.unrealized ?? 0),
        ledgerCost: used.ledgerCost + (piece.ledgerCost ?? 0), ledgerFairValue: used.ledgerFairValue + (piece.ledgerFairValue ?? 0),
        fairValue: used.fairValue + piece.fairValue,
      }
      pieces.push(piece)
    }
    // The own-use row takes the remainder, so the pieces add back to the original to the cent.
    const fairValue = cents(r.fairValue - used.fairValue)
    if (fairValue > 0) {
      out.push({
        ...r,
        name: `${r.name}, own use`,
        cost: cents(r.cost - used.cost),
        fairValue,
        pctOfNetAssets: Math.round((r.pctOfNetAssets - used.pct) * 1e6) / 1e6,
        ...(r.shares != null ? { shares: r.shares - used.shares } : {}),
        ...(r.unrealized != null ? { unrealized: cents(r.unrealized - used.unrealized) } : {}),
        ...(r.ledgerCost != null ? { ledgerCost: cents(r.ledgerCost - used.ledgerCost) } : {}),
        ...(r.ledgerFairValue != null ? { ledgerFairValue: cents(r.ledgerFairValue - used.ledgerFairValue) } : {}),
        ...(r.totalValue != null ? { totalValue: cents((r.distributions ?? 0) + fairValue) } : {}),
        stablecoinAllocation: { kind: 'own_use' },
      })
    } else {
      // Fully allocated: the flows still need a home, so the last piece keeps them.
      const last = pieces[pieces.length - 1] as any
      for (const k of ['invested', 'investedNew', 'investedFollowOn', 'distributions', 'moic'] as const) if ((r as any)[k] != null) last[k] = (r as any)[k]
      if (r.totalValue != null) last.totalValue = cents((r.distributions ?? 0) + last.fairValue)
      last.cost = cents(last.cost + (r.cost - used.cost))
    }
    out.push(...pieces)
  })
  return out
}

/** The stablecoin holdings, read off the holding lines the balance sheet already uses. */
export function stablecoinHoldingIds(lines: HoldingLines | undefined | null): Set<string> {
  return new Set(Object.entries(lines ?? {}).filter(([, l]) => l.code === STABLECOIN_LINE.code).map(([id]) => id))
}
