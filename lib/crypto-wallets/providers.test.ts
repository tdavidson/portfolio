import { describe, it, expect } from 'vitest'
import { zerionHistory, bitcoinHistory, bitcoinPositionsNow, type FetchLike } from './providers'

// Invented addresses and hashes only.
const ME = '0xaaaa000000000000000000000000000000001111'
const OTHER = '0xbbbb000000000000000000000000000000002222'

function fakeFetch(pages: Record<string, unknown>, seen: string[] = []): FetchLike {
  return async (url: string) => {
    seen.push(url)
    const key = Object.keys(pages).find(k => url.includes(k))
    if (!key) return { ok: false, status: 404, json: async () => ({}) }
    const body = pages[key]
    if (typeof body === 'number') return { ok: false, status: body, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => body }
  }
}

const tx = (hash: string, minedAt: string) => ({
  attributes: {
    hash, mined_at: minedAt, status: 'confirmed', sent_from: OTHER,
    transfers: [{ fungible_info: { symbol: 'ETH', implementations: [{ chain_id: 'ethereum', address: null, decimals: 18 }] }, direction: 'in', quantity: { int: '1000000000000000000', decimals: 18 }, sender: OTHER }],
  },
  relationships: { chain: { data: { id: 'ethereum' } } },
})

describe('zerionHistory', () => {
  it('reads every page, and records the newest movement once the history is finished', async () => {
    const seen: string[] = []
    const r = await zerionHistory({
      address: ME, chain: 'evm', apiKey: 'k', state: null,
      fetchImpl: fakeFetch({
        '/transactions/?': { data: [tx('0x2', '2026-02-01T00:00:00Z')], links: { next: 'https://api.zerion.io/v1/page2' } },
        '/v1/page2': { data: [tx('0x1', '2026-01-01T00:00:00Z')], links: {} },
      }, seen),
    })
    expect(r.complete).toBe(true)
    expect(r.legs).toHaveLength(2)
    expect(r.state).toEqual({ newest: '2026-02-01T00:00:00Z', next: null, pendingNewest: null })
    expect(seen[0]).not.toContain('filter%5Bchain_ids%5D')
  })

  it('stops at maxPages and carries on from the stored link next time', async () => {
    const pages = {
      '/transactions/?': { data: [tx('0x2', '2026-02-01T00:00:00Z')], links: { next: 'https://api.zerion.io/v1/page2' } },
      '/v1/page2': { data: [tx('0x1', '2026-01-01T00:00:00Z')], links: {} },
    }
    const first = await zerionHistory({ address: ME, chain: 'base', apiKey: 'k', state: null, maxPages: 1, fetchImpl: fakeFetch(pages) })
    expect(first.complete).toBe(false)
    expect(first.state).toMatchObject({ newest: null, next: 'https://api.zerion.io/v1/page2', pendingNewest: '2026-02-01T00:00:00Z' })
    const second = await zerionHistory({ address: ME, chain: 'base', apiKey: 'k', state: first.state, fetchImpl: fakeFetch(pages) })
    expect(second.complete).toBe(true)
    expect(second.state.newest).toBe('2026-02-01T00:00:00Z')
  })

  it('waits once on a rate limit, then keeps the pages read so far when it persists', async () => {
    const statuses: Record<string, number[]> = { '/v1/page2': [429, 429] }
    const page1 = { data: [tx('0x2', '2026-02-01T00:00:00Z')], links: { next: 'https://api.zerion.io/v1/page2' } }
    const fetchImpl: any = async (url: string) => {
      const q = Object.keys(statuses).find(k => url.includes(k))
      const st = q ? statuses[q].shift() : undefined
      if (st) return { ok: false, status: st, json: async () => ({}) }
      return { ok: true, status: 200, json: async () => page1 }
    }
    const slept: number[] = []
    const r = await zerionHistory({ address: ME, chain: 'evm', apiKey: 'k', state: null, fetchImpl, sleep: async ms => { slept.push(ms) } })
    expect(slept).toEqual([2000])
    expect(r.legs).toHaveLength(1)
    expect(r.complete).toBe(false)
    expect(r.state.next).toBe('https://api.zerion.io/v1/page2')
  })

  it('throws the rate limit when not even the first page could be read', async () => {
    const fetchImpl: any = async () => ({ ok: false, status: 429, json: async () => ({}) })
    await expect(zerionHistory({ address: ME, chain: 'evm', apiKey: 'k', state: null, fetchImpl, sleep: async () => {} })).rejects.toThrow(/rate-limiting/)
  })

  it('asks only for what is newer than the last sync, on the named chain', async () => {
    const seen: string[] = []
    await zerionHistory({ address: ME, chain: 'base', apiKey: 'k', state: { newest: '2026-02-01T00:00:00Z' }, fetchImpl: fakeFetch({ '/transactions/?': { data: [] } }, seen) })
    expect(seen[0]).toContain(`filter%5Bmin_mined_at%5D=${Date.parse('2026-02-01T00:00:00Z')}`)
    expect(seen[0]).toContain('filter%5Bchain_ids%5D=base')
  })

  it('refuses a stored link that is not the provider\'s, and follows none from a response', async () => {
    await expect(zerionHistory({ address: ME, chain: 'evm', apiKey: 'k', state: { next: 'https://elsewhere.example/x' }, fetchImpl: fakeFetch({}) })).rejects.toThrow(/not the history provider/)
    const seen: string[] = []
    const r = await zerionHistory({
      address: ME, chain: 'evm', apiKey: 'k', state: null,
      fetchImpl: fakeFetch({ '/transactions/?': { data: [tx('0x1', '2026-01-01T00:00:00Z')], links: { next: 'https://elsewhere.example/p2' } } }, seen),
    })
    expect(r.complete).toBe(true)
    expect(seen).toHaveLength(1)
  })

  it('explains a refused key and rate limiting', async () => {
    await expect(zerionHistory({ address: ME, chain: 'evm', apiKey: 'k', state: null, fetchImpl: fakeFetch({ '/transactions/?': 401 }) })).rejects.toThrow(/refused the API key/)
    await expect(zerionHistory({ address: ME, chain: 'evm', apiKey: 'k', state: null, fetchImpl: fakeFetch({ '/transactions/?': 429 }), sleep: async () => {} })).rejects.toThrow(/rate-limiting/)
  })
})

describe('bitcoinHistory', () => {
  const ADDR = 'bc1qexampleaddress000000000000000000000'
  const btx = (txid: string) => ({ txid, fee: 100, status: { confirmed: true, block_height: 1, block_time: 1_700_000_000 }, vin: [{ prevout: { scriptpubkey_address: 'bc1qsomeoneelse', value: 5000 } }], vout: [{ scriptpubkey_address: ADDR, value: 1000 }] })

  it('stops at the newest transaction already stored', async () => {
    const r = await bitcoinHistory({ address: ADDR, state: { newest: 'b' }, baseUrl: 'https://explorer.example/api', fetchImpl: fakeFetch({ '/txs/chain': [btx('c'), btx('b'), btx('a')] }) })
    expect(r.complete).toBe(true)
    expect(r.legs).toHaveLength(1)
    expect(r.state.newest).toBe('c')
  })

  it('pages by the last txid seen when a page is full', async () => {
    const full = Array.from({ length: 25 }, (_, i) => btx(`t${i}`))
    const seen: string[] = []
    const r = await bitcoinHistory({ address: ADDR, state: null, maxPages: 1, baseUrl: 'https://explorer.example/api', fetchImpl: fakeFetch({ '/txs/chain': full }, seen) })
    expect(r.complete).toBe(false)
    expect(r.state).toMatchObject({ next: 't24', pendingNewest: 't0', newest: null })
  })

  it('reads the confirmed balance', async () => {
    const [p] = await bitcoinPositionsNow({ address: ADDR, baseUrl: 'https://explorer.example/api', fetchImpl: fakeFetch({ [`/address/${ADDR}`]: { chain_stats: { funded_txo_sum: 150_000_000, spent_txo_sum: 25_000_000 } } }) })
    expect(p.units).toBe('1.25')
  })
})
