// Turning a provider's answer (or a CSV) into ledger rows, and deciding which rows are spam. Pure:
// no network, no database, so every rule here is tested on invented data.
//
// QUANTITIES ARE DECIMAL STRINGS, never JavaScript numbers. A token balance routinely carries 18
// decimals and Number cannot hold it; a float round-trip silently changes the last digits. Units go
// to Postgres `numeric` as strings, and the sums here use BigInt.

import { parseCsvRows } from '@/lib/admin-reporting/csv'
import {
  DUST_USD, type Classification, type FlagReason, type NormalizedLeg, type NormalizedPosition, type NormalizedToken,
} from './types'

// ---------------------------------------------------------------------------
// Decimal strings
// ---------------------------------------------------------------------------

const DECIMAL = /^-?\d+(\.\d+)?$/

/** A decimal string as written, or null when it is not one (an exponent, a comma, a word). */
export function decimalString(v: unknown): string | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    // Integers and short decimals print exactly; anything with an exponent is refused rather than guessed.
    const s = String(v)
    return DECIMAL.test(s) ? s : null
  }
  if (typeof v !== 'string') return null
  const s = v.trim()
  return DECIMAL.test(s) ? normalizeDecimal(s) : null
}

/** Strip leading zeros and trailing fractional zeros: "007.500" → "7.5", "-0.0" → "0". */
export function normalizeDecimal(s: string): string {
  let neg = s.startsWith('-')
  let [int, frac = ''] = (neg ? s.slice(1) : s).split('.')
  int = int.replace(/^0+(?=\d)/, '')
  frac = frac.replace(/0+$/, '')
  if (/^0*$/.test(int) && frac === '') neg = false
  return `${neg ? '-' : ''}${int || '0'}${frac ? `.${frac}` : ''}`
}

/** An integer amount in base units ("1234500") with `decimals` places → "1.2345". */
export function fromBaseUnits(int: string | bigint, decimals: number): string {
  const neg = String(int).startsWith('-')
  const digits = String(int).replace(/^-/, '').padStart(decimals + 1, '0')
  const whole = digits.slice(0, digits.length - decimals)
  const frac = decimals > 0 ? digits.slice(digits.length - decimals) : ''
  return normalizeDecimal(`${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`)
}

function scaleOf(s: string): number {
  const i = s.indexOf('.')
  return i < 0 ? 0 : s.length - i - 1
}

function toScaled(s: string, scale: number): bigint {
  const neg = s.startsWith('-')
  const [int, frac = ''] = (neg ? s.slice(1) : s).split('.')
  const n = BigInt(int + frac.padEnd(scale, '0'))
  return neg ? -n : n
}

/** Exact sum of decimal strings. */
export function decimalSum(values: string[]): string {
  const clean = values.map(v => decimalString(v)).filter((v): v is string => v !== null)
  if (clean.length === 0) return '0'
  const scale = Math.max(...clean.map(scaleOf))
  const total = clean.reduce((acc, v) => acc + toScaled(v, scale), BigInt(0))
  return fromBaseUnits(total, scale)
}

/** a − b, exactly. */
export function decimalSub(a: string, b: string): string {
  return decimalSum([a, b.startsWith('-') ? b.slice(1) : `-${b}`])
}

export function isZero(s: string): boolean {
  return /^-?0*(\.0*)?$/.test(s)
}

// ---------------------------------------------------------------------------
// Tokens and keys
// ---------------------------------------------------------------------------

/** EVM addresses are case-insensitive hex; Solana and Bitcoin addresses are case-sensitive. */
export function normalizeAddress(address: string): string {
  const a = address.trim()
  return /^0x[0-9a-fA-F]+$/.test(a) ? a.toLowerCase() : a
}

/** The key one token is stored under for a fund: its chain and contract, or the chain's native coin. */
export function tokenKey(chain: string, contract: string | null): string {
  return `${chain.toLowerCase()}:${contract ? normalizeAddress(contract) : 'native'}`
}

/** The key for a token held at an exchange, where there is no contract: the exchange and the symbol. */
export function exchangeTokenKey(exchange: string, symbol: string): string {
  return `${exchange.toLowerCase()}:${symbol.trim().toUpperCase()}`
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ---------------------------------------------------------------------------
// Zerion
// ---------------------------------------------------------------------------

/** A Zerion fungible_info as a token on the transaction's chain. Null for an NFT or an unreadable asset. */
export function zerionToken(info: any, chain: string): NormalizedToken | null {
  if (!info || typeof info !== 'object') return null
  const impls: any[] = Array.isArray(info.implementations) ? info.implementations : []
  const impl = impls.find(i => i?.chain_id === chain) ?? null
  const contract = impl?.address ? String(impl.address) : null
  const symbol = String(info.symbol ?? '').trim() || String(info.name ?? '').trim() || '?'
  return {
    key: tokenKey(chain, contract),
    chain,
    contractAddress: contract ? normalizeAddress(contract) : null,
    symbol: symbol.slice(0, 40),
    name: info.name ? String(info.name).slice(0, 200) : null,
    decimals: impl && Number.isInteger(impl.decimals) ? impl.decimals : null,
    providerId: info.id ? String(info.id) : null,
    verified: typeof info.flags?.verified === 'boolean' ? info.flags.verified : null,
    trash: info.flags?.is_trash === true,
  }
}

function zerionUnits(q: any): string | null {
  if (!q) return null
  if (typeof q.int === 'string' && Number.isInteger(q.decimals)) {
    const s = fromBaseUnits(q.int, q.decimals)
    return s.replace(/^-/, '')
  }
  const s = decimalString(q.numeric)
  return s ? s.replace(/^-/, '') : null
}

/**
 * One Zerion transaction as ledger legs: one per fungible transfer, plus the fee when this wallet
 * paid it. NFT transfers and failed transactions produce nothing (a failed transaction still burns
 * its fee, which is kept). `self` transfers (a wallet to itself) move nothing and are skipped.
 */
export function zerionLegs(item: any, walletAddress: string): NormalizedLeg[] {
  const a = item?.attributes
  if (!a) return []
  const chain = String(item?.relationships?.chain?.data?.id ?? '').trim()
  const hash = a.hash ? String(a.hash) : null
  const txnAt = typeof a.mined_at === 'string' ? a.mined_at : null
  if (!chain || !txnAt || Number.isNaN(Date.parse(txnAt))) return []
  const block = Number.isInteger(a.mined_at_block) ? a.mined_at_block : null
  const trashTx = a.flags?.is_trash === true
  const operation = a.operation_type ? String(a.operation_type) : null
  const me = normalizeAddress(walletAddress)
  const legs: NormalizedLeg[] = []
  const seen = new Map<string, number>()
  const keyFor = (base: string) => {
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return n === 1 ? base : `${base}#${n}`
  }

  if (a.status !== 'failed') {
    const transfers: any[] = Array.isArray(a.transfers) ? a.transfers : []
    for (const t of transfers) {
      if (!t?.fungible_info || t.nft_info) continue
      if (t.direction !== 'in' && t.direction !== 'out') continue
      const token = zerionToken(t.fungible_info, chain)
      const units = zerionUnits(t.quantity)
      if (!token || units === null) continue
      const counterparty = t.direction === 'in' ? t.sender : t.recipient
      legs.push({
        dedupKey: keyFor(`${hash ?? txnAt}:${t.direction}:${token.key}:${units}`),
        txHash: hash,
        blockHeight: block,
        txnAt,
        chain,
        token,
        direction: t.direction,
        units,
        valueUsd: num(t.value),
        priceUsd: num(t.price),
        isFee: false,
        counterparty: counterparty ? normalizeAddress(String(counterparty)) : null,
        operation,
        providerTrash: trashTx || token.trash,
      })
    }
  }

  // The fee is paid by whoever sent the transaction. A transaction someone else sent that merely
  // touches this wallet (a payment in, or a scam's zero-value transfer) costs this wallet nothing.
  const fee = a.fee
  const sentFrom = a.sent_from ? normalizeAddress(String(a.sent_from)) : null
  if (fee?.fungible_info && sentFrom === me) {
    const token = zerionToken(fee.fungible_info, chain)
    const units = zerionUnits(fee.quantity)
    if (token && units !== null && !isZero(units)) {
      legs.push({
        dedupKey: keyFor(`${hash ?? txnAt}:fee`),
        txHash: hash,
        blockHeight: block,
        txnAt,
        chain,
        token,
        direction: 'out',
        units,
        valueUsd: num(fee.value),
        priceUsd: num(fee.price),
        isFee: true,
        counterparty: null,
        operation,
        providerTrash: false,
      })
    }
  }
  return legs
}

/** A Zerion positions response as positions: plain balances and DeFi (staked, deposited, locked) ones. */
export function zerionPositions(body: any): NormalizedPosition[] {
  const rows: any[] = Array.isArray(body?.data) ? body.data : []
  const out: NormalizedPosition[] = []
  for (const r of rows) {
    const a = r?.attributes
    const chain = String(r?.relationships?.chain?.data?.id ?? '').trim()
    if (!a || !chain || a.flags?.is_trash === true) continue
    const token = zerionToken(a.fungible_info, chain)
    const units = zerionUnits(a.quantity)
    if (!token || units === null) continue
    const type = String(a.position_type ?? 'wallet')
    const protocol = a.protocol ? String(a.protocol) : null
    out.push({
      token,
      positionType: type,
      positionKey: type === 'wallet' && !protocol ? 'wallet' : `${type}:${protocol ?? ''}:${a.pool_address ?? a.name ?? ''}`.slice(0, 200),
      protocol,
      units,
      valueUsd: num(a.value),
      priceUsd: num(a.price),
      blockHeight: Number.isInteger(a.updated_at_block) ? a.updated_at_block : null,
    })
  }
  return out
}

// ---------------------------------------------------------------------------
// Bitcoin (an Esplora-style explorer API: mempool.space, blockstream.info)
// ---------------------------------------------------------------------------

export const BTC_TOKEN: NormalizedToken = {
  key: 'bitcoin:native', chain: 'bitcoin', contractAddress: null, symbol: 'BTC', name: 'Bitcoin',
  decimals: 8, providerId: null, verified: true, trash: false,
}

/**
 * One confirmed Bitcoin transaction as this address's net movement: what its outputs paid the
 * address less what its inputs spent from it. A send also gets its fee as its own leg, taken out of
 * the net so the two add up to what left the address.
 */
export function bitcoinLegs(tx: any, address: string): NormalizedLeg[] {
  if (!tx?.txid || !tx?.status?.confirmed) return []
  const at = Number(tx.status.block_time)
  if (!Number.isFinite(at)) return []
  const txnAt = new Date(at * 1000).toISOString()
  const vin: any[] = Array.isArray(tx.vin) ? tx.vin : []
  const vout: any[] = Array.isArray(tx.vout) ? tx.vout : []
  const spent: bigint = vin.filter(i => i?.prevout?.scriptpubkey_address === address)
    .reduce((s: bigint, i) => s + BigInt(Math.round(Number(i.prevout.value) || 0)), BigInt(0))
  const received: bigint = vout.filter(o => o?.scriptpubkey_address === address)
    .reduce((s: bigint, o) => s + BigInt(Math.round(Number(o.value) || 0)), BigInt(0))
  const fee = BigInt(Math.round(Number(tx.fee) || 0))
  const block = Number.isInteger(tx.status.block_height) ? tx.status.block_height : null
  const base = { txHash: String(tx.txid), blockHeight: block, txnAt, chain: 'bitcoin', token: BTC_TOKEN, priceUsd: null, valueUsd: null, operation: null, providerTrash: false }
  const legs: NormalizedLeg[] = []
  if (spent > BigInt(0)) {
    // This address paid in: what left it is spent − change; the fee is part of that.
    const out = spent - received
    const principal = out - fee
    const firstOther = vout.find(o => o?.scriptpubkey_address && o.scriptpubkey_address !== address)
    if (principal > BigInt(0)) {
      legs.push({ ...base, dedupKey: `${tx.txid}:out`, direction: 'out', units: fromBaseUnits(principal, 8), isFee: false, counterparty: firstOther?.scriptpubkey_address ?? null })
    } else if (principal < BigInt(0)) {
      legs.push({ ...base, dedupKey: `${tx.txid}:in`, direction: 'in', units: fromBaseUnits(-principal, 8), isFee: false, counterparty: null })
    }
    if (fee > BigInt(0)) legs.push({ ...base, dedupKey: `${tx.txid}:fee`, direction: 'out', units: fromBaseUnits(fee, 8), isFee: true, counterparty: null })
  } else if (received > BigInt(0)) {
    const sender = vin.find(i => i?.prevout?.scriptpubkey_address)?.prevout?.scriptpubkey_address ?? null
    legs.push({ ...base, dedupKey: `${tx.txid}:in`, direction: 'in', units: fromBaseUnits(received, 8), isFee: false, counterparty: sender })
  }
  return legs
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

const CSV_HEADERS: Record<string, string[]> = {
  date: ['date', 'time', 'timestamp', 'datetime', 'date utc', 'time utc'],
  tx_hash: ['tx hash', 'tx_hash', 'hash', 'transaction hash', 'txid', 'transaction id', 'id'],
  direction: ['direction', 'type', 'side', 'in/out'],
  units: ['units', 'amount', 'quantity', 'qty'],
  token: ['token', 'symbol', 'asset', 'currency', 'coin'],
  contract: ['contract', 'contract address', 'token address'],
  chain: ['chain', 'network'],
  value_usd: ['value usd', 'value_usd', 'usd value', 'value', 'usd'],
  counterparty: ['counterparty', 'from/to', 'address', 'other address'],
  fee: ['fee', 'is fee', 'is_fee'],
  note: ['note', 'notes', 'memo', 'description'],
}

const header = (s: string) => s.toLowerCase().replace(/[()$:*]/g, '').replace(/\s+/g, ' ').trim()

export interface CsvLegsResult {
  legs: NormalizedLeg[]
  /** Rows that could not be read, with the reason, by 1-based line number. */
  skipped: { line: number; reason: string }[]
}

/**
 * A CSV of movements for one wallet. Needs a header naming at least date, units and token; units
 * may be signed (negative = out) or paired with a direction column (in/out, buy/sell, deposit/withdrawal).
 * `exchange` names the exchange for an exchange account, whose tokens are keyed by symbol.
 */
export function csvLegs(text: string, opts: { chain: string; exchange?: string | null }): CsvLegsResult | string {
  const rows = parseCsvRows(text)
  if (rows.length < 2) return 'The file needs a header row and at least one movement.'
  const head = rows[0].map(header)
  const col: Record<string, number> = {}
  for (const [k, names] of Object.entries(CSV_HEADERS)) {
    const i = head.findIndex(h => names.includes(h))
    if (i >= 0) col[k] = i
  }
  for (const need of ['date', 'units', 'token']) {
    if (col[need] === undefined) return `The header needs a ${need} column (found: ${rows[0].join(', ')}).`
  }
  const legs: NormalizedLeg[] = []
  const skipped: CsvLegsResult['skipped'] = []
  const seen = new Map<string, number>()
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2
    const cell = (k: string) => (col[k] === undefined ? '' : (r[col[k]] ?? '').trim())
    const when = cell('date')
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(when) ? `${when}T00:00:00Z` : when)
    if (Number.isNaN(t)) return skipped.push({ line, reason: `"${when}" is not a date.` })
    let units = decimalString(cell('units').replace(/[,\s]/g, ''))
    if (units === null) return skipped.push({ line, reason: `"${cell('units')}" is not an amount.` })
    let direction: 'in' | 'out' | null = units.startsWith('-') ? 'out' : null
    units = units.replace(/^-/, '')
    const d = cell('direction').toLowerCase()
    if (/^(in|buy|deposit|receive|received|credit)$/.test(d)) direction = 'in'
    else if (/^(out|sell|withdraw|withdrawal|send|sent|debit)$/.test(d)) direction = direction ?? 'out'
    else if (!direction) direction = d ? null : 'in'
    if (!direction) return skipped.push({ line, reason: `"${cell('direction')}" is not in or out.` })
    const symbol = cell('token')
    if (!symbol) return skipped.push({ line, reason: 'No token.' })
    const chain = (cell('chain') || opts.chain).toLowerCase()
    const contract = cell('contract') || null
    const key = opts.exchange ? exchangeTokenKey(opts.exchange, symbol) : contract ? tokenKey(chain, contract) : `${chain}:${symbol.toUpperCase()}`
    const hash = cell('tx_hash') || null
    const txnAt = new Date(t).toISOString()
    const base = `${hash ?? txnAt}:${direction}:${key}:${units}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const usd = cell('value_usd').replace(/[$,\s]/g, '')
    legs.push({
      dedupKey: `csv:${n === 1 ? base : `${base}#${n}`}`,
      txHash: hash,
      blockHeight: null,
      txnAt,
      chain: opts.exchange ? opts.exchange.toLowerCase() : chain,
      token: {
        key, chain: opts.exchange ? opts.exchange.toLowerCase() : chain,
        contractAddress: contract ? normalizeAddress(contract) : null,
        symbol: symbol.toUpperCase().slice(0, 40), name: null, decimals: null, providerId: null, verified: null, trash: false,
      },
      direction,
      units,
      valueUsd: usd ? num(usd) : null,
      priceUsd: null,
      isFee: /^(true|yes|y|1|fee)$/i.test(cell('fee')),
      counterparty: cell('counterparty') ? normalizeAddress(cell('counterparty')) : null,
      operation: cell('note') || null,
      providerTrash: false,
    })
  })
  return { legs, skipped }
}

// ---------------------------------------------------------------------------
// Spam and the first classification
// ---------------------------------------------------------------------------

/**
 * True when `candidate` imitates `known` without being it: the same first four and last four
 * characters after any 0x. That is how address poisoning works. A scammer mints an address that
 * looks like one the victim uses, sends a dust or zero-value transfer from it, and waits for the
 * victim to copy it out of their history.
 */
export function imitates(candidate: string, known: string): boolean {
  const c = normalizeAddress(candidate).replace(/^0x/i, '')
  const k = normalizeAddress(known).replace(/^0x/i, '')
  if (c.length < 12 || k.length < 12 || c === k) return false
  return c.slice(0, 4).toLowerCase() === k.slice(0, 4).toLowerCase() && c.slice(-4).toLowerCase() === k.slice(-4).toLowerCase()
}

export interface SpamContext {
  /** The fund's own wallet addresses. */
  ownAddresses: string[]
  /** Addresses the fund has dealt with before in rows not set aside as spam. */
  knownCounterparties: string[]
}

/** Why a leg should be set aside, or null. Order matters: the most specific reason wins. */
export function spamReason(leg: NormalizedLeg, ctx: SpamContext): FlagReason | null {
  if (leg.isFee) return null
  const cp = leg.counterparty
  if (cp) {
    const own = ctx.ownAddresses.map(normalizeAddress)
    const known = ctx.knownCounterparties.map(normalizeAddress)
    const n = normalizeAddress(cp)
    if (!own.includes(n) && !known.includes(n) && [...own, ...known].some(k => imitates(n, k))) return 'address_poisoning'
  }
  if (leg.providerTrash) return 'provider_trash'
  if (isZero(leg.units)) return 'zero_value'
  if (leg.direction === 'in' && leg.valueUsd !== null && leg.valueUsd < DUST_USD && cp) {
    const n = normalizeAddress(cp)
    const seen = ctx.knownCounterparties.map(normalizeAddress).includes(n) || ctx.ownAddresses.map(normalizeAddress).includes(n)
    if (!seen) return 'dust_unknown_sender'
  }
  return null
}

/**
 * The classification a new row starts with: a suggestion a person confirms or changes. Only what
 * the data shows on its face. A buy, a sale or income needs to know where the money came from or
 * what it was for, so those stay unclassified for a person to decide.
 */
export function suggestClassification(leg: NormalizedLeg, flag: FlagReason | null, ownAddresses: string[]): Classification {
  if (flag) return 'spam'
  if (leg.isFee) return 'fee'
  if (leg.counterparty && ownAddresses.map(normalizeAddress).includes(normalizeAddress(leg.counterparty))) return 'transfer_internal'
  if (leg.operation === 'trade') return 'swap'
  // An exchange's own records say what a movement was (lib/crypto-wallets/gemini.ts).
  if (leg.operation === 'trade_buy') return 'buy'
  if (leg.operation === 'trade_sell') return 'sell'
  if (leg.operation === 'reward') return 'income'
  return 'unclassified'
}
