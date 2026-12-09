// Reading a wallet's history and positions from outside: Zerion for EVM chains and Solana, an
// Esplora-style explorer (mempool.space) for Bitcoin. Each takes an injectable fetch so tests run
// without a network, and each reads a bounded number of pages per call: a long history is read over
// several syncs, carrying on from where the last one stopped (sync_state).

import { bitcoinLegs, zerionLegs, zerionPositions, fromBaseUnits, BTC_TOKEN } from './normalize'
import type { NormalizedLeg, NormalizedPosition } from './types'

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

export interface SyncState {
  /** The newest movement already stored (ISO time for Zerion, a txid for Bitcoin). */
  newest?: string | null
  /** While a long history is being read: where the next page starts. */
  next?: string | null
  /** The newest movement seen in the history being read now; becomes `newest` once it is finished. */
  pendingNewest?: string | null
}

export interface HistoryPage {
  legs: NormalizedLeg[]
  state: SyncState
  /** True when the whole history up to now has been read. */
  complete: boolean
  pages: number
}

const ZERION = 'https://api.zerion.io'
const MEMPOOL = 'https://mempool.space/api'

/** EVM chains the `evm` wallet chain spans; a named chain filters to itself. */
const ZERION_CHAIN: Record<string, string | null> = {
  evm: null, ethereum: 'ethereum', base: 'base', arbitrum: 'arbitrum', optimism: 'optimism',
  polygon: 'polygon', avalanche: 'avalanche', 'binance-smart-chain': 'binance-smart-chain', solana: 'solana',
}

export function zerionSupports(chain: string): boolean {
  return chain in ZERION_CHAIN
}

function zerionHeaders(key: string) {
  return { Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`, Accept: 'application/json' }
}

/** A 429 from the provider: the caller keeps what it has read and carries on next time. */
export class RateLimited extends Error {
  constructor() { super('The history provider is rate-limiting this key. The next sync carries on from here.') }
}

const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

async function getJson(fetchImpl: FetchLike, url: string, headers?: Record<string, string>, sleep: (ms: number) => Promise<void> = pause): Promise<any> {
  let res = await fetchImpl(url, { headers })
  // A per-second limit (Zerion's free plan) clears in a moment: wait once before giving up.
  if (res.status === 429) { await sleep(2_000); res = await fetchImpl(url, { headers }) }
  if (res.status === 401 || res.status === 403) throw new Error('The history provider refused the API key. Check the key in the wallet settings.')
  if (res.status === 429) throw new RateLimited()
  if (!res.ok) throw new Error(`The history provider answered ${res.status}.`)
  return res.json()
}

/**
 * Zerion transactions, newest first. A first sync reads back to `historyFrom` (or the start); later
 * syncs read only what is newer than `state.newest`. At most `maxPages` pages (100 each) per call.
 */
export async function zerionHistory(opts: {
  address: string
  chain: string
  apiKey: string
  state: SyncState | null
  historyFrom?: string | null
  maxPages?: number
  fetchImpl?: FetchLike
  sleep?: (ms: number) => Promise<void>
}): Promise<HistoryPage> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  const state = opts.state ?? {}
  let url: string
  if (state.next) {
    // Only ever follow a link back to the provider: the stored value came from its response.
    if (!state.next.startsWith(`${ZERION}/`)) throw new Error('The stored page link is not the history provider\'s.')
    url = state.next
  } else {
    const p = new URLSearchParams({ currency: 'usd', 'page[size]': '100' })
    const chain = ZERION_CHAIN[opts.chain]
    if (chain) p.set('filter[chain_ids]', chain)
    const since = state.newest ? Date.parse(state.newest) : opts.historyFrom ? Date.parse(`${opts.historyFrom}T00:00:00Z`) : NaN
    if (Number.isFinite(since)) p.set('filter[min_mined_at]', String(since))
    url = `${ZERION}/v1/wallets/${encodeURIComponent(opts.address)}/transactions/?${p.toString()}`
  }
  const legs: NormalizedLeg[] = []
  let pendingNewest = state.pendingNewest ?? null
  let pages = 0
  const max = opts.maxPages ?? 20
  while (url && pages < max) {
    let body: any
    try {
      body = await getJson(fetchImpl, url, zerionHeaders(opts.apiKey), opts.sleep)
    } catch (e) {
      // Rate-limited part way through: keep the pages already read and start the next sync here,
      // rather than throwing them away and asking for the same pages again tomorrow.
      if (e instanceof RateLimited && pages > 0) break
      throw e
    }
    pages++
    const items: any[] = Array.isArray(body?.data) ? body.data : []
    for (const item of items) {
      const minedAt = item?.attributes?.mined_at
      if (typeof minedAt === 'string' && (!pendingNewest || minedAt > pendingNewest)) pendingNewest = minedAt
      legs.push(...zerionLegs(item, opts.address))
    }
    const next = typeof body?.links?.next === 'string' && body.links.next.startsWith(`${ZERION}/`) ? body.links.next : ''
    url = items.length > 0 ? next : ''
  }
  if (url) return { legs, pages, complete: false, state: { newest: state.newest ?? null, next: url, pendingNewest } }
  return { legs, pages, complete: true, state: { newest: pendingNewest ?? state.newest ?? null, next: null, pendingNewest: null } }
}

/** Zerion positions now: balances plus staked, deposited and locked positions. */
export async function zerionPositionsNow(opts: { address: string; chain: string; apiKey: string; fetchImpl?: FetchLike }): Promise<NormalizedPosition[]> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  const p = new URLSearchParams({ currency: 'usd', 'filter[positions]': 'no_filter', 'filter[trash]': 'only_non_trash' })
  const chain = ZERION_CHAIN[opts.chain]
  if (chain) p.set('filter[chain_ids]', chain)
  const body = await getJson(fetchImpl, `${ZERION}/v1/wallets/${encodeURIComponent(opts.address)}/positions/?${p.toString()}`, zerionHeaders(opts.apiKey))
  return zerionPositions(body)
}

/**
 * Bitcoin history from an Esplora API, newest first, 25 confirmed transactions a page. Stops at the
 * newest txid already stored, so later syncs read only what is new.
 */
export async function bitcoinHistory(opts: {
  address: string
  state: SyncState | null
  maxPages?: number
  fetchImpl?: FetchLike
  baseUrl?: string
}): Promise<HistoryPage> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  const base = opts.baseUrl ?? MEMPOOL
  const state = opts.state ?? {}
  const addr = encodeURIComponent(opts.address)
  let lastSeen = state.next ?? null
  let pendingNewest = state.pendingNewest ?? null
  const legs: NormalizedLeg[] = []
  let pages = 0
  const max = opts.maxPages ?? 20
  let done = false
  while (!done && pages < max) {
    const url = lastSeen ? `${base}/address/${addr}/txs/chain/${encodeURIComponent(lastSeen)}` : `${base}/address/${addr}/txs/chain`
    const txs = await getJson(fetchImpl, url)
    pages++
    const list: any[] = Array.isArray(txs) ? txs : []
    if (list.length === 0) { done = true; break }
    for (const tx of list) {
      if (state.newest && tx?.txid === state.newest) { done = true; break }
      if (!pendingNewest) pendingNewest = tx?.txid ?? null
      legs.push(...bitcoinLegs(tx, opts.address))
    }
    lastSeen = list[list.length - 1]?.txid ?? null
    if (list.length < 25) done = true
  }
  if (!done) return { legs, pages, complete: false, state: { newest: state.newest ?? null, next: lastSeen, pendingNewest } }
  return { legs, pages, complete: true, state: { newest: pendingNewest ?? state.newest ?? null, next: null, pendingNewest: null } }
}

/** A Bitcoin address's confirmed balance now. */
export async function bitcoinPositionsNow(opts: { address: string; fetchImpl?: FetchLike; baseUrl?: string }): Promise<NormalizedPosition[]> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  const body = await getJson(fetchImpl, `${opts.baseUrl ?? MEMPOOL}/address/${encodeURIComponent(opts.address)}`)
  const funded = BigInt(Math.round(Number(body?.chain_stats?.funded_txo_sum) || 0))
  const spent = BigInt(Math.round(Number(body?.chain_stats?.spent_txo_sum) || 0))
  return [{
    token: BTC_TOKEN, positionKey: 'wallet', positionType: 'wallet', protocol: null,
    units: fromBaseUnits(funded - spent, 8), valueUsd: null, priceUsd: null, blockHeight: null,
  }]
}
