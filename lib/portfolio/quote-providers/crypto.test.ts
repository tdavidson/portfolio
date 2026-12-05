import { describe, it, expect } from 'vitest'
import { coingeckoProvider, defillamaProvider, endOfDayUtc, geckoId, llamaKey } from './crypto'
import type { PriceFeed } from '../quotes'

// Invented contracts only.
const feed = (p: Partial<PriceFeed>): PriceFeed => ({
  id: 'f1', companyId: 'c1', kind: 'digital_asset', symbol: 'ABC', quoteCurrency: 'USD', quoteScale: 1, activeFrom: '2026-01-01', ...p,
})
const CONTRACT = '0x1111000000000000000000000000000000000001'

function fake(routes: Record<string, unknown>, seen: string[] = []) {
  return async (url: string) => {
    seen.push(url)
    const key = Object.keys(routes).find(k => url.includes(k))
    const body = key ? routes[key] : undefined
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}) } as any
    if (typeof body === 'number') return { ok: false, status: body, json: async () => ({}) } as any
    return { ok: true, status: 200, json: async () => body } as any
  }
}

describe('keys', () => {
  it('prices a token by chain and contract, a native coin and a well-known symbol by CoinGecko id', () => {
    expect(llamaKey(feed({ chain: 'avalanche', contractAddress: CONTRACT }))).toBe(`avax:${CONTRACT}`)
    expect(llamaKey(feed({ chain: 'base' }))).toBe('coingecko:ethereum')
    expect(llamaKey(feed({ symbol: 'BTC' }))).toBe('coingecko:bitcoin')
    expect(llamaKey(feed({ symbol: 'NOPE' }))).toBeNull()
    expect(geckoId(feed({ providerId: 'acme-token' }))).toBe('acme-token')
    expect(llamaKey(feed({ providerId: 'coingecko:acme-token' }))).toBe('coingecko:acme-token')
  })
  it('the day ends at 00:00 UTC the next day', () => {
    expect(endOfDayUtc('2026-09-30')).toBe(Date.parse('2026-10-01T00:00:00Z') / 1000)
  })
})

describe('defillamaProvider', () => {
  it('asks for the historical price at the end of a past day and stores it as a close', async () => {
    const seen: string[] = []
    const out = await defillamaProvider.fetch([feed({ chain: 'ethereum', contractAddress: CONTRACT })], {
      fundId: 'x', asOfDate: '2026-09-30',
      fetchImpl: fake({ '/prices/historical/': { coins: { [`ethereum:${CONTRACT}`]: { price: 2.5 } } } }, seen),
    } as any)
    expect(seen[0]).toContain(`/prices/historical/${Date.parse('2026-10-01T00:00:00Z') / 1000}/`)
    expect(out.get('f1')).toEqual({ price: 2.5, asOfDate: '2026-09-30', basis: 'close' })
  })

  it('falls back to CoinGecko for what DefiLlama cannot price', async () => {
    const out = await defillamaProvider.fetch([feed({ providerId: 'acme-token' })], {
      fundId: 'x', asOfDate: '2026-09-30',
      fetchImpl: fake({ '/prices/historical/': { coins: {} }, '/coins/acme-token/history?date=01-10-2026': { market_data: { current_price: { usd: 0.75 } } } }),
    } as any)
    expect(out.get('f1')).toEqual({ price: 0.75, asOfDate: '2026-09-30', basis: 'close' })
  })
})

describe('coingeckoProvider', () => {
  it('prices today as intraday', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const out = await coingeckoProvider.fetch([feed({ symbol: 'ETH' })], {
      fundId: 'x', fetchImpl: fake({ '/simple/price': { ethereum: { usd: 3000 } } }),
    } as any)
    expect(out.get('f1')).toEqual({ price: 3000, asOfDate: today, basis: 'intraday' })
  })
  it('a rate limit is an error the next run recovers from', async () => {
    await expect(coingeckoProvider.fetch([feed({ symbol: 'ETH' })], { fundId: 'x', fetchImpl: fake({ '/simple/price': 429 }) } as any)).rejects.toThrow(/rate-limited/)
  })
})
