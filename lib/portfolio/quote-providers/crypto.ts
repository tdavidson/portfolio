import { envCredential } from '@/lib/credentials/env'
import type { PriceFeed } from '../quotes'
import type { ProviderContext, QuoteProvider, QuoteResult } from './types'

// ---------------------------------------------------------------------------
// Token prices: DefiLlama first (no key, prices a token by its contract on its chain), CoinGecko
// for what DefiLlama cannot price (by CoinGecko's own coin id, with an optional demo key).
//
// THE DAILY CUT. A token trades around the clock, so "the price on 30 September" needs a rule.
// The rule here is the price at the END of that day in UTC: 00:00 UTC on the next day. That is
// the cut CoinGecko's daily history uses and the one a person reading a chart at midnight UTC
// sees. A date that has not ended yet (today) is priced now and stored as 'intraday', which the
// close treats as a quote that is not a final close.
//
// Like every adapter, these return a price and the date it belongs to and nothing else (see
// ./index.ts): no scaling, no FX, no discount.
// ---------------------------------------------------------------------------

type Fetch = NonNullable<ProviderContext['fetchImpl']>

const LLAMA = 'https://coins.llama.fi'
const GECKO = 'https://api.coingecko.com/api/v3'

/** Our chain names → DefiLlama's. */
const LLAMA_CHAIN: Record<string, string> = {
  ethereum: 'ethereum', base: 'base', arbitrum: 'arbitrum', optimism: 'optimism', polygon: 'polygon',
  avalanche: 'avax', 'binance-smart-chain': 'bsc', bsc: 'bsc', solana: 'solana', bitcoin: 'bitcoin',
}

/** A chain's native coin, by CoinGecko id (DefiLlama accepts `coingecko:<id>` too). */
const NATIVE_COIN: Record<string, string> = {
  ethereum: 'ethereum', base: 'ethereum', arbitrum: 'ethereum', optimism: 'ethereum',
  polygon: 'polygon-ecosystem-token', avalanche: 'avalanche-2', 'binance-smart-chain': 'binancecoin', bsc: 'binancecoin',
  solana: 'solana', bitcoin: 'bitcoin',
}

/** Symbols that name one coin wherever they trade, for a feed with no chain or contract (an exchange's BTC). */
const WELL_KNOWN: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', USDC: 'usd-coin', USDT: 'tether', DAI: 'dai',
  AVAX: 'avalanche-2', BNB: 'binancecoin', POL: 'polygon-ecosystem-token', MATIC: 'polygon-ecosystem-token',
  LINK: 'chainlink', UNI: 'uniswap', AAVE: 'aave', ARB: 'arbitrum', OP: 'optimism',
}

export const DAY_MS = 86_400_000

/** The UTC instant that ends `date`, in seconds. */
export function endOfDayUtc(date: string): number {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) + DAY_MS) / 1000)
}

/** The CoinGecko coin id this feed is priced by, when there is one. */
export function geckoId(feed: PriceFeed): string | null {
  if (feed.providerId && !feed.providerId.includes(':')) return feed.providerId
  if (feed.providerId?.startsWith('coingecko:')) return feed.providerId.slice('coingecko:'.length)
  const chain = (feed.chain ?? '').toLowerCase()
  if (chain && !feed.contractAddress && NATIVE_COIN[chain]) return NATIVE_COIN[chain]
  return WELL_KNOWN[feed.symbol.toUpperCase()] ?? null
}

/** The DefiLlama coin key for a feed: `<chain>:<contract>` for a token, `coingecko:<id>` otherwise. */
export function llamaKey(feed: PriceFeed): string | null {
  if (feed.providerId?.includes(':')) return feed.providerId
  const chain = (feed.chain ?? '').toLowerCase()
  if (feed.contractAddress && LLAMA_CHAIN[chain]) return `${LLAMA_CHAIN[chain]}:${feed.contractAddress}`
  const id = geckoId(feed)
  return id ? `coingecko:${id}` : null
}

/** Which date a price is for, and whether that day has ended. */
function wanted(ctx: ProviderContext, now = Date.now()): { date: string; ended: boolean } {
  const today = new Date(now).toISOString().slice(0, 10)
  const date = ctx.asOfDate ?? today
  return { date, ended: endOfDayUtc(date) * 1000 <= now }
}

async function getJson(fetchImpl: Fetch, url: string, headers?: Record<string, string>): Promise<any> {
  const res = await fetchImpl(url, headers ? { headers } : undefined)
  if (res.status === 429) throw new Error('rate-limited; the next run carries on')
  if (!res.ok) throw new Error(`answered ${res.status}`)
  return res.json()
}

export const defillamaProvider: QuoteProvider = {
  name: 'defillama',
  async fetch(feeds: PriceFeed[], ctx: ProviderContext): Promise<Map<string, QuoteResult>> {
    const fetchImpl = ctx.fetchImpl ?? (fetch as unknown as Fetch)
    const out = new Map<string, QuoteResult>()
    const { date, ended } = wanted(ctx)
    const keyed = feeds.map(f => [f, llamaKey(f)] as const).filter((x): x is readonly [PriceFeed, string] => !!x[1])
    // A long URL is refused by some proxies; 50 coins a call is well inside every limit.
    for (let i = 0; i < keyed.length; i += 50) {
      const batch = keyed.slice(i, i + 50)
      const coins = Array.from(new Set(batch.map(([, k]) => k))).map(encodeURIComponent).join(',')
      const url = ended
        ? `${LLAMA}/prices/historical/${endOfDayUtc(date)}/${coins}?searchWidth=6h`
        : `${LLAMA}/prices/current/${coins}`
      const body = await getJson(fetchImpl, url)
      const got = body?.coins ?? {}
      for (const [feed, key] of batch) {
        const hit = got[key] ?? got[key.toLowerCase()]
        const price = Number(hit?.price)
        if (!Number.isFinite(price) || price < 0) continue
        out.set(feed.id, { price, asOfDate: date, basis: ended ? 'close' : 'intraday' })
      }
    }
    // What DefiLlama could not price, CoinGecko may.
    const missing = feeds.filter(f => !out.has(f.id))
    if (missing.length > 0) {
      const fallback = await coingeckoProvider.fetch(missing, ctx).catch(() => new Map<string, QuoteResult>())
      for (const [id, q] of Array.from(fallback.entries())) out.set(id, q)
    }
    return out
  },
}

export const coingeckoProvider: QuoteProvider = {
  name: 'coingecko',
  async fetch(feeds: PriceFeed[], ctx: ProviderContext): Promise<Map<string, QuoteResult>> {
    const fetchImpl = ctx.fetchImpl ?? (fetch as unknown as Fetch)
    const key = envCredential('coingecko')
    const headers: Record<string, string> = { Accept: 'application/json', ...(key ? { 'x-cg-demo-api-key': key } : {}) }
    const out = new Map<string, QuoteResult>()
    const { date, ended } = wanted(ctx)
    const ids = feeds.map(f => [f, geckoId(f)] as const).filter((x): x is readonly [PriceFeed, string] => !!x[1])
    if (ids.length === 0) return out
    if (!ended) {
      const unique = Array.from(new Set(ids.map(([, id]) => id)))
      const body = await getJson(fetchImpl, `${GECKO}/simple/price?vs_currencies=usd&ids=${unique.map(encodeURIComponent).join(',')}`, headers)
      for (const [feed, id] of ids) {
        const price = Number(body?.[id]?.usd)
        if (Number.isFinite(price) && price >= 0) out.set(feed.id, { price, asOfDate: date, basis: 'intraday' })
      }
      return out
    }
    // History is one coin a call; the date is the day whose 00:00 UTC ends the wanted date.
    const next = new Date(endOfDayUtc(date) * 1000)
    const dmy = `${String(next.getUTCDate()).padStart(2, '0')}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${next.getUTCFullYear()}`
    const byId = new Map<string, number | null>()
    for (const [feed, id] of ids) {
      if (!byId.has(id)) {
        const body = await getJson(fetchImpl, `${GECKO}/coins/${encodeURIComponent(id)}/history?date=${dmy}&localization=false`, headers)
        const price = Number(body?.market_data?.current_price?.usd)
        byId.set(id, Number.isFinite(price) && price >= 0 ? price : null)
      }
      const price = byId.get(id)
      if (price != null) out.set(feed.id, { price, asOfDate: date, basis: 'close' })
    }
    return out
  },
}
