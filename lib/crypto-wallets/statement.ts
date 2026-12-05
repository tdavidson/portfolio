// A wallet account's statement for a period, like a bank statement: per token, the units it held at
// the start, what came in and went out, and what it held at the end, with the chain's own reading
// beside the closing figure so a gap shows at once. Spam and set-aside rows are left out, as they
// are from every units figure (service.ts ledgerUnits).

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { decimalSub, decimalSum, isZero } from './normalize'
import { db, isDate, observedPositions, readAll, today, walletFor, type WalletActor } from './service'

export interface StatementRow { token_id: string; symbol: string | null; direction: 'in' | 'out'; units: string; txn_date: string }
export interface StatementLine {
  tokenId: string
  symbol: string
  opening: string
  in: string
  out: string
  closing: string
  /** What the chain (or exchange) last reported on or before the end, and when. */
  chainUnits: string | null
  chainAsOf: string | null
  /** Closing less the chain's reading, when there is one and they differ. */
  difference: string | null
  movements: number
}

/** Pure: the statement lines from every ledger row up to the end date and the chain's readings. */
export function statementLines(rows: StatementRow[], from: string, observed: { token_id: string; units: unknown; as_of_date: string }[]): StatementLine[] {
  const by = new Map<string, { symbol: string; opening: string[]; ins: string[]; outs: string[]; movements: number }>()
  const get = (id: string, symbol: string | null) => {
    const l = by.get(id) ?? { symbol: symbol ?? '?', opening: [], ins: [], outs: [], movements: 0 }
    if (symbol && l.symbol === '?') l.symbol = symbol
    by.set(id, l)
    return l
  }
  for (const r of rows) {
    const l = get(r.token_id, r.symbol)
    if (r.txn_date < from) l.opening.push(r.direction === 'in' ? String(r.units) : `-${r.units}`)
    else {
      ;(r.direction === 'in' ? l.ins : l.outs).push(String(r.units))
      l.movements++
    }
  }
  const chain = new Map<string, { units: string[]; asOf: string }>()
  for (const o of observed) {
    const c = chain.get(o.token_id) ?? { units: [], asOf: o.as_of_date }
    c.units.push(String(o.units))
    chain.set(o.token_id, c)
    get(o.token_id, null)
  }
  const out: StatementLine[] = []
  for (const [tokenId, l] of Array.from(by.entries())) {
    const opening = decimalSum(l.opening)
    const ins = decimalSum(l.ins)
    const outs = decimalSum(l.outs)
    const closing = decimalSub(decimalSum([opening, ins]), outs)
    const c = chain.get(tokenId)
    const chainUnits = c ? decimalSum(c.units) : null
    if (isZero(opening) && l.movements === 0 && isZero(closing) && (chainUnits === null || isZero(chainUnits))) continue
    const diff = chainUnits === null ? null : decimalSub(closing, chainUnits)
    out.push({
      tokenId, symbol: l.symbol, opening, in: ins, out: outs, closing,
      chainUnits, chainAsOf: c?.asOf ?? null, difference: diff !== null && !isZero(diff) ? diff : null, movements: l.movements,
    })
  }
  return out.sort((a, b) => a.symbol.localeCompare(b.symbol))
}

/** A wallet's statement from one date to another (to defaults to today, from to the first of to's month). */
export async function walletStatement(admin: SupabaseClient, actor: WalletActor, input: { wallet_id?: unknown; from?: unknown; to?: unknown }): Promise<Outcome<{
  walletId: string; label: string | null; vehicle: string | null; from: string; to: string; lines: StatementLine[]
}>> {
  const w = await walletFor(admin, actor, input.wallet_id, 'read')
  if (!w.ok) return w
  const to = typeof input.to === 'string' && input.to ? input.to : today()
  const from = typeof input.from === 'string' && input.from ? input.from : `${to.slice(0, 8)}01`
  if (!isDate(from) || !isDate(to)) return fail(400, 'from and to must be dates written YYYY-MM-DD.')
  if (from > to) return fail(400, 'from must be on or before to.')
  const { rows, error } = await readAll((f, t) => db(admin).from('crypto_wallet_transactions')
    .select('token_id, direction, units, txn_date, crypto_tokens(symbol)')
    .eq('fund_id', actor.fundId).eq('wallet_id', w.value.id).lte('txn_date', to).neq('status', 'ignored').neq('classification', 'spam')
    .not('token_id', 'is', null).order('id').range(f, t), 500_000)
  if (error) return dbFail(error, 'crypto-wallet-statement')
  const obs = await observedPositions(admin, actor.fundId, [w.value.id], to)
  if (!obs.ok) return obs
  const lines = statementLines(
    (rows as any[]).map(r => ({ token_id: r.token_id, symbol: r.crypto_tokens?.symbol ?? null, direction: r.direction, units: String(r.units), txn_date: r.txn_date })),
    from, obs.value.filter(o => o.token_id),
  )
  return done({ walletId: w.value.id, label: w.value.label ?? w.value.address ?? null, vehicle: w.value.portfolio_group ?? null, from, to, lines })
}
