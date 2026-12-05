// Gemini, read-only: an exchange account's trades, transfers and balances through Gemini's private
// REST API, with a key that has only the Auditor role (it can read and cannot trade or withdraw).
//
// Every private call is a POST with an empty body; the request is in a signed header:
//   X-GEMINI-APIKEY     the key
//   X-GEMINI-PAYLOAD    base64 of JSON { request: <path>, nonce, ...params }
//   X-GEMINI-SIGNATURE  hex HMAC-SHA384 of that base64 string, keyed by the secret
//
// What becomes a ledger row: a trade's crypto side (and, for a crypto-for-crypto trade, both sides,
// which is a swap), a crypto deposit or withdrawal, a staking or earn reward, an admin credit or
// debit, and a fee paid in a token. Fiat (USD, EUR, GBP, SGD and the like) is the fund's cash at the
// exchange, recorded like a bank account, so it is not a token: a trade against fiat is one row
// valued at what was paid or received, fee included.

import { createHmac } from 'crypto'
import { exchangeTokenKey } from './normalize'
import type { NormalizedLeg, NormalizedPosition, NormalizedToken } from './types'

export type GeminiFetch = (url: string, init: { method: 'POST'; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

const GEMINI = 'https://api.gemini.com'
export const GEMINI_FIAT = new Set(['USD', 'EUR', 'GBP', 'SGD', 'CAD', 'AUD', 'HKD', 'CHF', 'JPY'])
/** Quote currencies a Gemini symbol can end in, longest first so GUSD is not read as USD. */
const QUOTES = ['GUSD', 'USDT', 'USDC', 'RLUSD', 'USD', 'EUR', 'GBP', 'SGD', 'BTC', 'ETH', 'DAI', 'FIL', 'SOL']

let lastNonce = 0
function nonce(): number {
  lastNonce = Math.max(lastNonce + 1, Date.now())
  return lastNonce
}

export function geminiHeaders(path: string, params: Record<string, unknown>, key: string, secret: string, n = nonce()): Record<string, string> {
  const payload = Buffer.from(JSON.stringify({ request: path, nonce: n, ...params })).toString('base64')
  return {
    'Content-Type': 'text/plain', 'Content-Length': '0', 'Cache-Control': 'no-cache',
    'X-GEMINI-APIKEY': key, 'X-GEMINI-PAYLOAD': payload,
    'X-GEMINI-SIGNATURE': createHmac('sha384', secret).update(payload).digest('hex'),
  }
}

async function call(path: string, params: Record<string, unknown>, creds: { key: string; secret: string }, fetchImpl?: GeminiFetch, base = GEMINI): Promise<any> {
  const f = fetchImpl ?? (fetch as unknown as GeminiFetch)
  const res = await f(`${base}${path}`, { method: 'POST', headers: geminiHeaders(path, params, creds.key, creds.secret) })
  if (res.status === 429) throw new Error('Gemini is rate limiting; the next sync carries on.')
  if (res.status === 401 || res.status === 403) throw new Error('Gemini refused the key. Check it is an Auditor key for this account and has not expired.')
  if (!res.ok) throw new Error(`Gemini answered ${res.status}.`)
  return res.json()
}

export function geminiToken(symbol: string): NormalizedToken {
  const s = symbol.trim().toUpperCase()
  return { key: exchangeTokenKey('gemini', s), chain: 'gemini', contractAddress: null, symbol: s, name: null, decimals: null, providerId: null, verified: true, trash: false }
}

/** Split a Gemini market symbol (btcusd, ethbtc, solgusd) into base and quote. */
export function splitSymbol(symbol: string): { base: string; quote: string } | null {
  const s = symbol.trim().toUpperCase()
  for (const q of QUOTES) if (s.length > q.length && s.endsWith(q)) return { base: s.slice(0, -q.length), quote: q }
  return null
}

const iso = (ms: unknown) => new Date(Number(ms)).toISOString()
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const dec = (v: unknown) => String(v ?? '0').replace(/^-/, '')

function leg(p: Omit<NormalizedLeg, 'blockHeight' | 'providerTrash' | 'priceUsd'> & { priceUsd?: number | null }): NormalizedLeg {
  return { blockHeight: null, providerTrash: false, priceUsd: p.priceUsd ?? null, ...p }
}

/** One trade as ledger legs. */
export function tradeLegs(t: any): NormalizedLeg[] {
  const pair = splitSymbol(String(t?.symbol ?? ''))
  if (!pair || !t?.tid) return []
  const at = iso(t.timestampms ?? num(t.timestamp) * 1000)
  const buy = String(t.type).toLowerCase() === 'buy'
  const amount = num(t.amount)
  const price = num(t.price)
  const feeCcy = String(t.fee_currency ?? '').toUpperCase()
  const fee = num(t.fee_amount)
  const fiatQuote = GEMINI_FIAT.has(pair.quote)
  const hash = `gemini-trade-${t.tid}`
  const out: NormalizedLeg[] = []
  // Against fiat, the value is the cash: what a buy cost with its fee, what a sale brought in after it.
  const gross = amount * price
  const feeInQuote = feeCcy === pair.quote ? fee : 0
  const value = fiatQuote && pair.quote === 'USD' ? Math.round((buy ? gross + feeInQuote : gross - feeInQuote) * 100) / 100 : null
  out.push(leg({
    dedupKey: `gemini:trade:${t.tid}:base`, txHash: hash, txnAt: at, chain: 'gemini', token: geminiToken(pair.base),
    direction: buy ? 'in' : 'out', units: dec(t.amount), valueUsd: value, priceUsd: pair.quote === 'USD' ? price : null,
    isFee: false, counterparty: null, operation: buy ? 'trade_buy' : 'trade_sell', raw: t,
  }))
  if (!fiatQuote) {
    // Crypto for crypto: the other side moves too, and the two are a swap.
    out.push(leg({
      dedupKey: `gemini:trade:${t.tid}:quote`, txHash: hash, txnAt: at, chain: 'gemini', token: geminiToken(pair.quote),
      direction: buy ? 'out' : 'in', units: String(Math.round(gross * 1e10) / 1e10), valueUsd: null,
      isFee: false, counterparty: null, operation: 'trade', raw: null,
    }))
  }
  if (fee > 0 && feeCcy && !GEMINI_FIAT.has(feeCcy) && !(fiatQuote && feeCcy === pair.quote)) {
    out.push(leg({
      dedupKey: `gemini:trade:${t.tid}:fee`, txHash: hash, txnAt: at, chain: 'gemini', token: geminiToken(feeCcy),
      direction: 'out', units: dec(t.fee_amount), valueUsd: null, isFee: true, counterparty: null, operation: 'fee', raw: null,
    }))
  }
  return out
}

/** One transfer (deposit, withdrawal, reward, admin credit or debit) as ledger legs. */
export function transferLegs(t: any): NormalizedLeg[] {
  const ccy = String(t?.currency ?? '').toUpperCase()
  if (!ccy || GEMINI_FIAT.has(ccy) || !t?.eid) return []
  const status = String(t.status ?? 'Complete')
  if (!['Complete', 'Advanced'].includes(status)) return []
  const type = String(t.type ?? '')
  const inbound = ['Deposit', 'Reward', 'AdminCredit'].includes(type)
  if (!inbound && !['Withdrawal', 'AdminDebit'].includes(type)) return []
  const at = iso(t.timestampms)
  const hash = t.txHash ? String(t.txHash) : `gemini-transfer-${t.eid}`
  const out: NormalizedLeg[] = [leg({
    dedupKey: `gemini:transfer:${t.eid}`, txHash: hash, txnAt: at, chain: 'gemini', token: geminiToken(ccy),
    direction: inbound ? 'in' : 'out', units: dec(t.amount), valueUsd: null, isFee: false,
    counterparty: t.destination ? String(t.destination) : null,
    operation: type === 'Reward' ? 'reward' : type === 'Deposit' ? 'receive' : type === 'Withdrawal' ? 'send' : type.toLowerCase(), raw: t,
  })]
  const feeCcy = String(t.feeCurrency ?? '').toUpperCase()
  if (num(t.feeAmount) > 0 && feeCcy && !GEMINI_FIAT.has(feeCcy)) {
    out.push(leg({
      dedupKey: `gemini:transfer:${t.eid}:fee`, txHash: hash, txnAt: at, chain: 'gemini', token: geminiToken(feeCcy),
      direction: 'out', units: dec(t.feeAmount), valueUsd: null, isFee: true, counterparty: null, operation: 'fee', raw: null,
    }))
  }
  return out
}

export interface GeminiState { trades?: number | null; transfers?: number | null }

export interface GeminiPage { legs: NormalizedLeg[]; state: GeminiState; complete: boolean; pages: number }

/**
 * New trades and transfers since the last sync. Each list is read oldest-first from a timestamp:
 * ask for what is on or after it, then carry on from the newest returned plus one millisecond, until
 * a page comes back empty. Bounded per call; a long history is read over several syncs.
 */
export async function geminiHistory(opts: {
  creds: { key: string; secret: string }
  state: GeminiState | null
  account?: string | null
  historyFrom?: string | null
  maxPages?: number
  fetchImpl?: GeminiFetch
  sleep?: (ms: number) => Promise<void>
  baseUrl?: string
}): Promise<GeminiPage> {
  const state: GeminiState = { ...(opts.state ?? {}) }
  const start = opts.historyFrom ? Date.parse(`${opts.historyFrom}T00:00:00Z`) : 0
  const max = opts.maxPages ?? 10
  const sleep = opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const account = opts.account ? { account: opts.account } : {}
  const legs: NormalizedLeg[] = []
  let pages = 0
  let complete = true

  let since = (state.trades ?? start) || 0
  for (;;) {
    if (pages >= max) { complete = false; break }
    const list = await call('/v1/mytrades', { limit_trades: 500, timestamp: since, ...account }, opts.creds, opts.fetchImpl, opts.baseUrl)
    pages++
    const rows: any[] = Array.isArray(list) ? list : []
    if (rows.length === 0) break
    for (const t of rows) legs.push(...tradeLegs(t))
    const newest = Math.max(...rows.map(t => num(t.timestampms)))
    since = newest + 1
    state.trades = since
    if (rows.length < 500) break
  }

  let tSince = (state.transfers ?? start) || 0
  let first = true
  for (;;) {
    if (pages >= max) { complete = false; break }
    // Gemini allows the transfers list about once every five seconds.
    if (!first) await sleep(5000)
    first = false
    const list = await call('/v2/transfers', { limit_transfers: 50, timestamp: tSince, show_completed_deposit_advances: false, ...account }, opts.creds, opts.fetchImpl, opts.baseUrl)
    pages++
    const rows: any[] = Array.isArray(list) ? list : []
    if (rows.length === 0) break
    for (const t of rows) legs.push(...transferLegs(t))
    tSince = Math.max(...rows.map(t => num(t.timestampms))) + 1
    state.transfers = tSince
    if (rows.length < 50) break
  }
  return { legs, state, complete, pages }
}

/** The account's balances now, crypto only (fiat is cash, recorded like a bank account). */
export async function geminiPositionsNow(opts: { creds: { key: string; secret: string }; account?: string | null; fetchImpl?: GeminiFetch; baseUrl?: string }): Promise<NormalizedPosition[]> {
  const list = await call('/v1/balances', opts.account ? { account: opts.account } : {}, opts.creds, opts.fetchImpl, opts.baseUrl)
  const rows: any[] = Array.isArray(list) ? list : []
  return rows
    .filter(b => b?.currency && !GEMINI_FIAT.has(String(b.currency).toUpperCase()) && num(b.amount) !== 0)
    .map(b => ({
      token: geminiToken(String(b.currency)), positionKey: 'wallet', positionType: 'wallet', protocol: null,
      units: dec(b.amount), valueUsd: null, priceUsd: null, blockHeight: null,
    }))
}
