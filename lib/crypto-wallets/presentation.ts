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
