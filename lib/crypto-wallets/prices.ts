// Daily token prices for the holdings the wallet ledger maps tokens to.
//
// A token holding is priced like any quoted holding: one price feed on the holding
// (price_feeds), daily observations (price_observations), and marks booked from them the way a
// listed share is marked. This file only makes sure each mapped token's holding HAS a feed, pointed
// at the right coin, and fetches prices for a date on request. The daily worker prices yesterday
// for every feed whose provider is defillama or coingecko (app/api/cron/crypto-wallet-sync).

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { syncFundQuotes } from '@/lib/portfolio/quote-sync'
import { db, isDate, today, writesFundWide, type WalletActor } from './service'

type Admin = SupabaseClient

export const TOKEN_PRICE_PROVIDERS = ['defillama', 'coingecko'] as const

export interface FeedPlan {
  companyId: string
  holding: string
  symbol: string
  chain: string | null
  contract: string | null
  providerId: string | null
  /** 'created' (would be, on a preview), 'exists' (already priced by a token feed), 'other' (priced another way, left alone). */
  status: 'created' | 'exists' | 'other'
  feedId: string | null
}

/**
 * Give every holding a token is mapped to a DefiLlama price feed, unless it already has a feed. A
 * holding with tokens on several chains is priced by its first token (the same coin on two chains
 * trades at one price). Value-only tokens (an LP share, a locked position) are left out: they have no
 * clean per-unit price.
 */
export async function ensureTokenFeeds(admin: Admin, actor: WalletActor, opts: { dry_run?: boolean } = {}): Promise<Outcome<{ feeds: FeedPlan[] }>> {
  if (!opts.dry_run && !writesFundWide(actor)) return fail(403, 'A holding\'s price feed applies to every entity, so only someone who can change every entity can set it up.')
  const [{ data: tokens, error: tErr }, { data: feeds, error: fErr }, { data: cuts }] = await Promise.all([
    db(admin).from('crypto_tokens').select('id, symbol, chain, contract_address, company_id, valuation, status, companies(name, holding_type)')
      .eq('fund_id', actor.fundId).eq('status', 'active').eq('valuation', 'units').not('company_id', 'is', null).order('created_at'),
    db(admin).from('price_feeds').select('id, company_id, provider, active_until').eq('fund_id', actor.fundId),
    db(admin).from('crypto_cutovers').select('cutover_date').eq('fund_id', actor.fundId).order('cutover_date').limit(1),
  ])
  if (tErr) return dbFail(tErr, 'crypto-feeds-tokens')
  if (fErr) return dbFail(fErr, 'crypto-feeds-read')
  const firstCutover: string | null = (cuts as any[])?.[0]?.cutover_date ?? null
  const feedBy = new Map<string, any>()
  for (const f of (feeds as any[]) ?? []) if (!f.active_until) feedBy.set(f.company_id, f)

  const out: FeedPlan[] = []
  const seen = new Set<string>()
  for (const t of (tokens as any[]) ?? []) {
    if (seen.has(t.company_id)) continue
    seen.add(t.company_id)
    const holding = t.companies?.name ?? 'Holding'
    const existing = feedBy.get(t.company_id)
    const plan: FeedPlan = {
      companyId: t.company_id, holding, symbol: t.symbol, chain: t.chain ?? null, contract: t.contract_address ?? null,
      // A token's provider_id is the wallet provider's own id (Zerion calls ether "eth"), not a
      // CoinGecko id, so it never names the coin here: the chain and contract (or, for a native
      // coin, the chain) do.
      providerId: null,
      status: existing ? ((TOKEN_PRICE_PROVIDERS as readonly string[]).includes(existing.provider) ? 'exists' : 'other') : 'created',
      feedId: existing?.id ?? null,
    }
    if (!existing && !opts.dry_run) {
      // Priced from the token's first ledger movement, so composition can value any past date;
      // with no movement yet, from the first cutover (the date the books need a price), else today.
      const { data: first } = await db(admin).from('crypto_wallet_transactions').select('txn_date')
        .eq('fund_id', actor.fundId).eq('token_id', t.id).neq('classification', 'spam').order('txn_date').limit(1)
      const activeFrom: string = (first as any[])?.[0]?.txn_date ?? firstCutover ?? today()
      // An exchange's token (gemini:BTC) has no chain to price by; the symbol names the coin.
      const onchain = t.chain && !String(t.chain).includes('gemini')
      const { data: created, error } = await db(admin).from('price_feeds').insert({
        fund_id: actor.fundId, company_id: t.company_id, kind: 'digital_asset', symbol: t.symbol,
        chain: onchain ? t.chain : null, contract_address: onchain ? t.contract_address : null,
        quote_currency: 'USD', quote_scale: 1, provider: 'defillama', provider_id: plan.providerId,
        active_from: activeFrom, created_by: actor.userId,
        notes: 'Created from the wallet ledger\'s token mapping.',
      }).select('id').single()
      if (error) return dbFail(error, 'crypto-feeds-create')
      plan.feedId = created.id
    }
    out.push(plan)
  }
  return done({ feeds: out })
}

/** Fetch and store token prices for one date (a period end, a cutover date), for every token feed. */
export async function priceTokensOn(admin: Admin, actor: WalletActor, input: { date?: unknown }): Promise<Outcome<{ date: string; stored: number; errors: string[]; unpriced: string[] }>> {
  const date = input.date === undefined ? today() : input.date
  if (!isDate(date)) return fail(400, 'date must be written YYYY-MM-DD.')
  if (date > today()) return fail(400, 'A price for a date that has not come yet cannot be fetched.')
  if (!writesFundWide(actor)) return fail(403, 'Prices apply to every entity, so only someone who can change every entity can fetch them.')
  const { data: feeds, error } = await db(admin).from('price_feeds').select('id, symbol').eq('fund_id', actor.fundId).in('provider', TOKEN_PRICE_PROVIDERS as unknown as string[])
  if (error) return dbFail(error, 'crypto-prices-feeds')
  const ids = ((feeds as any[]) ?? []).map(f => f.id as string)
  if (ids.length === 0) return fail(409, 'No holding is priced from a token feed yet. Map tokens to holdings, then set up their price feeds.')
  const r = await syncFundQuotes(admin, actor.fundId, today(), { asOfDate: date, feedIds: ids })
  const { data: got } = await db(admin).from('price_observations').select('feed_id').eq('fund_id', actor.fundId).eq('as_of_date', date).in('feed_id', ids)
  const priced = new Set(((got as any[]) ?? []).map(o => o.feed_id))
  return done({
    date, stored: r.stored, errors: r.errors,
    unpriced: ((feeds as any[]) ?? []).filter(f => !priced.has(f.id)).map(f => f.symbol as string),
  })
}

/** The stored price per holding on a date, from its active token feed. */
export async function tokenPricesOn(admin: Admin, fundId: string, companyIds: string[], date: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (companyIds.length === 0) return out
  const { data: feeds } = await db(admin).from('price_feeds').select('id, company_id, quote_scale, active_from, active_until')
    .eq('fund_id', fundId).in('company_id', companyIds).lte('active_from', date)
  const live = ((feeds as any[]) ?? []).filter(f => !f.active_until || f.active_until >= date)
  if (live.length === 0) return out
  const { data: obs } = await db(admin).from('price_observations').select('feed_id, price').eq('fund_id', fundId).eq('as_of_date', date).in('feed_id', live.map(f => f.id))
  const byFeed = new Map<string, number>(((obs as any[]) ?? []).map(o => [o.feed_id, Number(o.price)]))
  for (const f of live) {
    const p = byFeed.get(f.id)
    if (p !== undefined && Number.isFinite(p)) out.set(f.company_id, p / Number(f.quote_scale || 1))
  }
  return out
}
