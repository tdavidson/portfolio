// Wallet accounts, their ledger, tokens and asset groups: the one implementation the web routes,
// the MCP tools and the sync worker all call (MCP parity). Every function returns an Outcome, so a
// refusal is worded once and reaches both doors.
//
// SCOPING. A wallet belongs to one entity (crypto_wallets.portfolio_group). A caller sees the
// wallets of the entities they see and changes those of the entities they may write. Tokens and
// asset groups are fund-wide: anyone who sees wallets reads them, and only a caller who can write
// every entity changes them, since a token's mapping applies to every wallet that holds it.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { EntityScope } from '@/lib/access/entity-scope'
import { PRICE_CADENCES, parseCadence, type PriceCadence, ENTRY_MODES, parseEntryMode, type EntryMode } from './cadence'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { decryptApiKey, encrypt, decrypt } from '@/lib/crypto'
import { envCredential } from '@/lib/credentials/env'
import { logActivity } from '@/lib/activity'
import {
  CLASSIFICATIONS, ONCHAIN_CHAINS, TOKEN_STATUSES, TOKEN_VALUATIONS, WALLET_KINDS, WALLET_PROVIDERS, FLAG_REASON_TEXT,
  type Classification, type FlagReason, type NormalizedLeg, type NormalizedPosition, type NormalizedToken, type WalletProvider,
} from './types'
import { csvLegs, decimalSum, isZero, normalizeAddress, spamReason, suggestClassification } from './normalize'
import { geminiHistory, geminiPositionsNow, type GeminiFetch } from './gemini'
import {
  bitcoinHistory, bitcoinPositionsNow, zerionHistory, zerionPositionsNow, zerionSupports, type FetchLike, type SyncState,
} from './providers'

type Admin = SupabaseClient

export interface WalletActor {
  fundId: string
  userId: string | null
  scope: EntityScope
  isAdmin: boolean
  via: 'web' | 'mcp' | 'api' | 'automatic'
}

export const today = () => new Date().toISOString().slice(0, 10)
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
export const db = (admin: Admin) => admin as any

export function sees(actor: WalletActor, group: string | null): boolean {
  const names = actor.scope.vehicleNames
  if (names === null) return true
  return group !== null && names.includes(group)
}

export function writes(actor: WalletActor, group: string | null): boolean {
  if (actor.via === 'automatic') return true
  const names = actor.scope.writableNames
  if (names === null) return true
  return group !== null && names.includes(group)
}

/** Tokens and groups apply across every entity's wallets, so only a caller who writes every entity changes them. */
export function writesFundWide(actor: WalletActor): boolean {
  return actor.via === 'automatic' || actor.scope.writableNames === null
}

/** Read every row a query returns, a page at a time (PostgREST caps a single read). */
export async function readAll<T = any>(build: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>, cap = 50_000): Promise<{ rows: T[]; error: any }> {
  const rows: T[] = []
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await build(from, from + 999)
    if (error) return { rows, error }
    const page = data ?? []
    rows.push(...(page as T[]))
    if (page.length < 1000) break
  }
  return { rows, error: null }
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

// ---------------------------------------------------------------------------
// Settings: the history provider's key
// ---------------------------------------------------------------------------

export interface WalletSettings {
  zerionKey: 'settings' | 'environment' | null
  /** Show digital-asset holdings as their own balance sheet line (fund_settings.digital_assets_line). */
  digitalAssetsLine: boolean
  /** How often the daily tick stores token prices (cadence.ts), and the weekday for weekly (0 = Sunday). */
  priceCadence: PriceCadence
  priceWeekday: number
  /** What each pricing day does with the books: stage drafts, post, or nothing (cadence.ts). */
  entryMode: EntryMode
}

export async function walletSettings(admin: Admin, actor: WalletActor): Promise<Outcome<WalletSettings>> {
  // '*' so a deployment without the presentation migration still reads (the column is just absent).
  const { data, error } = await db(admin).from('fund_settings').select('*').eq('fund_id', actor.fundId).maybeSingle()
  if (error) return dbFail(error, 'crypto-wallet-settings')
  return done({
    zerionKey: data?.zerion_api_key_encrypted ? 'settings' : envCredential('zerion') ? 'environment' : null,
    digitalAssetsLine: data?.digital_assets_line === true,
    priceCadence: parseCadence(data?.token_price_cadence),
    priceWeekday: Number.isInteger(data?.token_price_weekday) ? data.token_price_weekday : 5,
    entryMode: parseEntryMode(data?.token_entry_mode),
  })
}

/** Save (or clear, with an empty string) the fund's Zerion key, or set the balance sheet line. Admins only. */
export async function saveWalletSettings(admin: Admin, actor: WalletActor, input: { zerion_api_key?: string | null; digital_assets_line?: unknown; price_cadence?: unknown; price_weekday?: unknown; entry_mode?: unknown }): Promise<Outcome<WalletSettings>> {
  if (!actor.isAdmin) return fail(403, 'Only an admin can change the wallet settings.')
  if (input.zerion_api_key === undefined && input.digital_assets_line === undefined && input.price_cadence === undefined && input.price_weekday === undefined && input.entry_mode === undefined) {
    return fail(400, 'Pass zerion_api_key (an empty string clears it), digital_assets_line, price_cadence, price_weekday or entry_mode.')
  }
  const updates: Record<string, unknown> = {}
  if (input.entry_mode !== undefined) {
    if (!(ENTRY_MODES as readonly unknown[]).includes(input.entry_mode)) return fail(400, `entry_mode must be one of ${ENTRY_MODES.join(', ')}.`)
    updates.token_entry_mode = input.entry_mode
  }
  if (input.price_cadence !== undefined) {
    if (!(PRICE_CADENCES as readonly unknown[]).includes(input.price_cadence)) return fail(400, `price_cadence must be one of ${PRICE_CADENCES.join(', ')}.`)
    updates.token_price_cadence = input.price_cadence
  }
  if (input.price_weekday !== undefined) {
    const n = Number(input.price_weekday)
    if (!Number.isInteger(n) || n < 0 || n > 6) return fail(400, 'price_weekday must be 0 (Sunday) to 6 (Saturday).')
    updates.token_price_weekday = n
  }
  if (input.digital_assets_line !== undefined) {
    if (typeof input.digital_assets_line !== 'boolean') return fail(400, 'digital_assets_line must be true or false.')
    updates.digital_assets_line = input.digital_assets_line
  }
  const key = typeof input.zerion_api_key === 'string' ? input.zerion_api_key.trim() : ''
  if (input.zerion_api_key === undefined) { /* key unchanged */ }
  else if (!key) updates.zerion_api_key_encrypted = null
  else {
    if (key.length > 500) return fail(400, 'That key is too long.')
    const kek = process.env.ENCRYPTION_KEY
    if (!kek) return fail(500, 'Server misconfiguration: ENCRYPTION_KEY not set')
    const { data: s, error } = await db(admin).from('fund_settings').select('encryption_key_encrypted').eq('fund_id', actor.fundId).maybeSingle()
    if (error) return dbFail(error, 'crypto-wallet-settings-dek')
    let dek: string
    if (s?.encryption_key_encrypted) dek = decrypt(s.encryption_key_encrypted, kek)
    else {
      const { randomBytes } = await import('crypto')
      dek = randomBytes(32).toString('hex')
      updates.encryption_key_encrypted = encrypt(dek, kek)
    }
    updates.zerion_api_key_encrypted = encrypt(key, dek)
  }
  const { error } = await db(admin).from('fund_settings').update(updates).eq('fund_id', actor.fundId)
  if (error) return dbFail(error, 'crypto-wallet-settings-save')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.settings', {
    ...(input.zerion_api_key !== undefined ? { zerionKey: key ? 'saved' : 'cleared' } : {}),
    ...(input.digital_assets_line !== undefined ? { digitalAssetsLine: input.digital_assets_line } : {}),
    ...(updates.token_price_cadence !== undefined ? { priceCadence: updates.token_price_cadence } : {}),
    ...(updates.token_price_weekday !== undefined ? { priceWeekday: updates.token_price_weekday } : {}),
    ...(updates.token_entry_mode !== undefined ? { entryMode: updates.token_entry_mode } : {}),
    via: actor.via,
  })
  return walletSettings(admin, actor)
}

async function zerionKey(admin: Admin, fundId: string): Promise<string | null> {
  const { data } = await db(admin).from('fund_settings').select('zerion_api_key_encrypted, encryption_key_encrypted').eq('fund_id', fundId).maybeSingle()
  if (data?.zerion_api_key_encrypted && data?.encryption_key_encrypted) {
    try { return decryptApiKey(data.zerion_api_key_encrypted, data.encryption_key_encrypted) } catch { /* fall through to the environment */ }
  }
  return envCredential('zerion')
}

// ---------------------------------------------------------------------------
// Wallets
// ---------------------------------------------------------------------------

export interface WalletRow {
  id: string
  vehicle: string | null
  kind: string
  chain: string
  address: string
  label: string | null
  provider: string
  syncEnabled: boolean
  active: boolean
  holdingId: string | null
  lastSyncedAt: string | null
  lastSyncError: string | null
  historyComplete: boolean
  historyFrom: string | null
  verifiedAt: string | null
  /** Ledger rows still to classify, and those set aside as spam. */
  unclassified: number
  spam: number
}

function walletOut(w: any, counts?: { unclassified: number; spam: number }): WalletRow {
  return {
    id: w.id, vehicle: w.portfolio_group ?? null, kind: w.kind ?? 'onchain', chain: w.chain, address: w.address,
    label: w.label ?? null, provider: w.provider ?? 'manual', syncEnabled: w.sync_enabled === true, active: w.active !== false,
    holdingId: w.company_id ?? null, lastSyncedAt: w.last_synced_at ?? null, lastSyncError: w.last_sync_error ?? null,
    historyComplete: w.last_synced_at != null && !(w.sync_state as SyncState | null)?.next, historyFrom: w.history_from ?? null, verifiedAt: w.verified_at ?? null,
    unclassified: counts?.unclassified ?? 0, spam: counts?.spam ?? 0,
  }
}

export async function visibleWallets(admin: Admin, actor: WalletActor): Promise<Outcome<any[]>> {
  const { data, error } = await db(admin).from('crypto_wallets').select('*').eq('fund_id', actor.fundId).order('created_at')
  if (error) return dbFail(error, 'crypto-wallets-list')
  return done(((data as any[]) ?? []).filter(w => sees(actor, w.portfolio_group ?? null)))
}

export async function walletFor(admin: Admin, actor: WalletActor, id: unknown, need: 'read' | 'write'): Promise<Outcome<any>> {
  if (typeof id !== 'string' || !id) return fail(400, 'wallet_id is required.')
  const { data, error } = await db(admin).from('crypto_wallets').select('*').eq('fund_id', actor.fundId).eq('id', id).maybeSingle()
  if (error) return dbFail(error, 'crypto-wallet-read')
  if (!data || !sees(actor, data.portfolio_group ?? null)) return fail(404, 'Wallet not found.')
  if (need === 'write' && !writes(actor, data.portfolio_group ?? null)) return fail(403, `You cannot change ${data.portfolio_group}'s wallets.`)
  return done(data)
}

export const VERIFICATION_METHODS = ['signed_message', 'test_transaction', 'custodian_statement'] as const

/**
 * Record how the fund showed it controls a wallet (a signed message, a small test transaction, or a
 * custodian's statement), or clear it (method null). Anyone can watch any address, so an unverified
 * wallet is an assertion, not evidence.
 */
export async function verifyWallet(admin: Admin, actor: WalletActor, input: { wallet_id?: unknown; method?: unknown; note?: unknown }): Promise<Outcome<{ id: string; verifiedAt: string | null; method: string | null }>> {
  const w = await walletFor(admin, actor, input.wallet_id, 'write')
  if (!w.ok) return w
  const method = input.method === null || input.method === '' ? null : input.method
  if (method !== null && !(VERIFICATION_METHODS as readonly unknown[]).includes(method)) return fail(400, `method must be one of ${VERIFICATION_METHODS.join(', ')}, or null to clear.`)
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 500) : null
  const verifiedAt = method ? new Date().toISOString() : null
  const { error } = await db(admin).from('crypto_wallets')
    .update({ verified_at: verifiedAt, verification_method: method, verification_note: method ? note : null })
    .eq('fund_id', actor.fundId).eq('id', w.value.id)
  if (error) return dbFail(error, 'crypto-wallet-verify')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.verify', { walletId: w.value.id, method, via: actor.via })
  return done({ id: w.value.id, verifiedAt, method: method as string | null })
}

export async function listWallets(admin: Admin, actor: WalletActor, opts: { includeInactive?: boolean } = {}): Promise<Outcome<WalletRow[]>> {
  const w = await visibleWallets(admin, actor)
  if (!w.ok) return w
  const wallets = w.value.filter(x => opts.includeInactive || x.active !== false)
  if (wallets.length === 0) return done([])
  const ids = wallets.map(x => x.id)
  const [open, spam] = await Promise.all([
    readAll(( f, t) => db(admin).from('crypto_wallet_transactions').select('wallet_id').eq('fund_id', actor.fundId).in('wallet_id', ids).eq('classification', 'unclassified').neq('status', 'ignored').range(f, t)),
    readAll((f, t) => db(admin).from('crypto_wallet_transactions').select('wallet_id').eq('fund_id', actor.fundId).in('wallet_id', ids).eq('classification', 'spam').range(f, t)),
  ])
  if (open.error || spam.error) return dbFail(open.error ?? spam.error, 'crypto-wallets-counts')
  const count = (rows: any[]) => rows.reduce((m, r) => m.set(r.wallet_id, (m.get(r.wallet_id) ?? 0) + 1), new Map<string, number>())
  const o = count(open.rows), s = count(spam.rows)
  return done(wallets.map(x => walletOut(x, { unclassified: o.get(x.id) ?? 0, spam: s.get(x.id) ?? 0 })))
}

export interface SaveWalletInput {
  id?: string
  vehicle?: string
  kind?: string
  chain?: string
  address?: string
  label?: string | null
  provider?: string
  sync_enabled?: boolean
  history_from?: string | null
  active?: boolean
}

/** Add a wallet account, or change one (label, entity, provider, sync, history start, active). */
export async function saveWallet(admin: Admin, actor: WalletActor, input: SaveWalletInput): Promise<Outcome<WalletRow>> {
  const updates: Record<string, unknown> = {}
  if (input.label !== undefined) {
    const label = typeof input.label === 'string' ? input.label.trim() : ''
    if (label.length > 200) return fail(400, 'label must be at most 200 characters.')
    updates.label = label || null
  }
  if (input.history_from !== undefined) {
    if (input.history_from !== null && input.history_from !== '' && !isDate(input.history_from)) return fail(400, 'history_from must be a date written YYYY-MM-DD.')
    updates.history_from = input.history_from || null
  }
  if (input.active !== undefined) updates.active = input.active === true
  if (input.sync_enabled !== undefined) updates.sync_enabled = input.sync_enabled === true

  let vehicle: string | undefined
  if (input.vehicle !== undefined) {
    const { data: vs, error } = await db(admin).from('fund_vehicles').select('name, aliases').eq('fund_id', actor.fundId)
    if (error) return dbFail(error, 'crypto-wallet-vehicles')
    const match = ((vs as any[]) ?? []).find(v => v.name === input.vehicle || ((v.aliases as string[] | null) ?? []).includes(String(input.vehicle)))
    if (!match) return fail(400, `No entity named "${input.vehicle}" in this fund.`)
    if (!writes(actor, match.name)) return fail(403, `You cannot add wallets to ${match.name}.`)
    vehicle = match.name
    updates.portfolio_group = match.name
  }

  if (input.provider !== undefined) {
    if (!(WALLET_PROVIDERS as readonly string[]).includes(String(input.provider))) return fail(400, `provider must be one of: ${WALLET_PROVIDERS.join(', ')}.`)
    updates.provider = input.provider
  }

  if (input.id) {
    const found = await walletFor(admin, actor, input.id, 'write')
    if (!found.ok) return found
    const w = found.value
    const provider = (updates.provider as string | undefined) ?? w.provider
    const check = providerFits(provider, w.kind, w.chain)
    if (check) return fail(400, check)
    if (Object.keys(updates).length === 0) return done(walletOut(w))
    updates.updated_at = new Date().toISOString()
    const { data, error } = await db(admin).from('crypto_wallets').update(updates).eq('id', w.id).eq('fund_id', actor.fundId).select('*').single()
    if (error) return dbFail(error, 'crypto-wallet-update')
    if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.update', { walletId: w.id, fields: Object.keys(updates), via: actor.via })
    return done(walletOut(data))
  }

  if (!vehicle) return fail(400, 'vehicle is required: the entity whose wallet this is.')
  const kind = input.kind ?? 'onchain'
  if (!(WALLET_KINDS as readonly string[]).includes(kind)) return fail(400, `kind must be one of: ${WALLET_KINDS.join(', ')}.`)
  const chain = typeof input.chain === 'string' ? input.chain.trim().toLowerCase() : ''
  if (!chain) return fail(400, kind === 'exchange' ? 'chain is required: the exchange\'s name (for example "exchange-a").' : `chain is required: one of ${ONCHAIN_CHAINS.join(', ')}.`)
  if (kind === 'onchain' && !(ONCHAIN_CHAINS as readonly string[]).includes(chain)) return fail(400, `chain must be one of: ${ONCHAIN_CHAINS.join(', ')}.`)
  if (chain.length > 40 || !/^[a-z0-9-]+$/.test(chain)) return fail(400, 'chain must be a short name of letters, digits and dashes.')
  const rawAddress = typeof input.address === 'string' ? input.address.trim() : ''
  if (!rawAddress) return fail(400, kind === 'exchange' ? 'address is required: a name or number for the exchange account.' : 'address is required.')
  if (rawAddress.length > 200) return fail(400, 'address must be at most 200 characters.')
  if (kind === 'onchain') {
    if (['evm', 'ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'binance-smart-chain'].includes(chain) && !/^0x[0-9a-fA-F]{40}$/.test(rawAddress)) return fail(400, 'An EVM address is 0x followed by 40 hex characters.')
    if (chain === 'solana' && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(rawAddress)) return fail(400, 'That is not a Solana address.')
    if (chain === 'bitcoin' && !/^(bc1|[13]|tb1)[a-zA-HJ-NP-Z0-9]{20,90}$/.test(rawAddress)) return fail(400, 'That is not a Bitcoin address.')
  }
  const provider = (updates.provider as string | undefined)
    ?? (kind === 'exchange' ? 'csv' : chain === 'bitcoin' ? 'bitcoin' : 'zerion')
  // Gemini syncs once its read-only key is saved (saveWalletCredentials), so it starts switched off.
  const check = providerFits(provider, kind, chain)
  if (check) return fail(400, check)
  const address = kind === 'onchain' ? normalizeAddress(rawAddress) : rawAddress
  const { data, error } = await db(admin).from('crypto_wallets').insert({
    fund_id: actor.fundId, company_id: null, chain, address, kind, provider,
    label: updates.label ?? null, portfolio_group: vehicle, history_from: updates.history_from ?? null,
    sync_enabled: input.sync_enabled ?? (provider === 'zerion' || provider === 'bitcoin'),
    created_by: actor.userId,
  }).select('*').single()
  if (error) {
    if (error.code === '23505') return fail(400, 'That address is already in this fund on this chain. Adding it twice would count its tokens twice.')
    return dbFail(error, 'crypto-wallet-add')
  }
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.add', { walletId: data.id, chain, kind, via: actor.via })
  return done(walletOut(data))
}

function providerFits(provider: string, kind: string, chain: string): string | null {
  if (provider === 'zerion' && (kind !== 'onchain' || !zerionSupports(chain))) return 'Zerion reads on-chain wallets on EVM chains and Solana only.'
  if (provider === 'bitcoin' && chain !== 'bitcoin') return 'The Bitcoin explorer reads Bitcoin addresses only.'
  if (provider === 'gemini' && (kind !== 'exchange' || chain !== 'gemini')) return 'The Gemini API reads a Gemini exchange account only (kind exchange, chain gemini).'
  return null
}

// ---------------------------------------------------------------------------
// Storing movements and positions
// ---------------------------------------------------------------------------

async function ensureTokens(admin: Admin, fundId: string, tokens: NormalizedToken[]): Promise<Outcome<Map<string, { id: string; status: string }>>> {
  const byKey = new Map<string, NormalizedToken>()
  for (const t of tokens) if (!byKey.has(t.key)) byKey.set(t.key, t)
  const keys = Array.from(byKey.keys())
  const out = new Map<string, { id: string; status: string }>()
  if (keys.length === 0) return done(out)
  for (const part of chunks(keys, 200)) {
    const rows = part.map(k => {
      const t = byKey.get(k)!
      return {
        fund_id: fundId, token_key: k, chain: t.chain, contract_address: t.contractAddress, symbol: t.symbol, name: t.name,
        decimals: t.decimals, provider_id: t.providerId, verified: t.verified, status: t.trash ? 'spam' : 'active',
      }
    })
    const { error } = await db(admin).from('crypto_tokens').upsert(rows, { onConflict: 'fund_id,token_key', ignoreDuplicates: true })
    if (error) return dbFail(error, 'crypto-tokens-ensure')
    const { data, error: readErr } = await db(admin).from('crypto_tokens').select('id, token_key, status').eq('fund_id', fundId).in('token_key', part)
    if (readErr) return dbFail(readErr, 'crypto-tokens-read')
    for (const r of (data as any[]) ?? []) out.set(r.token_key, { id: r.id, status: r.status })
  }
  return done(out)
}

async function spamContext(admin: Admin, fundId: string): Promise<Outcome<{ own: string[]; known: Set<string> }>> {
  const [{ data: ws, error }, cps] = await Promise.all([
    db(admin).from('crypto_wallets').select('address').eq('fund_id', fundId),
    readAll((f, t) => db(admin).from('crypto_wallet_transactions').select('counterparty').eq('fund_id', fundId)
      .neq('classification', 'spam').not('counterparty', 'is', null).range(f, t)),
  ])
  if (error || cps.error) return dbFail(error ?? cps.error, 'crypto-spam-context')
  return done({
    own: ((ws as any[]) ?? []).map(w => String(w.address)),
    known: new Set(cps.rows.map((r: any) => normalizeAddress(String(r.counterparty)))),
  })
}

/** Store legs for a wallet: tokens first, then the rows, oldest first so spam checks learn as they go. Returns how many were new. */
export async function storeLegs(admin: Admin, fundId: string, wallet: any, legs: NormalizedLeg[], source: WalletProvider, userId: string | null): Promise<Outcome<{ added: number; flagged: number }>> {
  if (legs.length === 0) return done({ added: 0, flagged: 0 })
  const tokens = await ensureTokens(admin, fundId, legs.map(l => l.token))
  if (!tokens.ok) return tokens
  const ctx = await spamContext(admin, fundId)
  if (!ctx.ok) return ctx
  const known = ctx.value.known
  const sorted = [...legs].sort((a, b) => a.txnAt.localeCompare(b.txnAt))
  let flagged = 0
  const rows = sorted.map(l => {
    const token = tokens.value.get(l.token.key)
    const flag: FlagReason | null = spamReason(l, { ownAddresses: ctx.value.own, knownCounterparties: Array.from(known) })
      ?? (token?.status === 'spam' ? 'provider_trash' : null)
    if (flag) flagged++
    else if (l.counterparty) known.add(normalizeAddress(l.counterparty))
    const classification: Classification = suggestClassification(l, flag, ctx.value.own)
    return {
      fund_id: fundId, wallet_id: wallet.id, dedup_key: l.dedupKey.slice(0, 500), tx_hash: l.txHash, block_height: l.blockHeight,
      txn_at: l.txnAt, txn_date: l.txnAt.slice(0, 10), chain: l.chain, token_id: token?.id ?? null, direction: l.direction,
      units: l.units, value_usd: l.valueUsd, price_usd: l.priceUsd, is_fee: l.isFee, counterparty: l.counterparty,
      operation: l.operation ? l.operation.slice(0, 200) : null, classification,
      // Spam is set aside so it is never booked; a person can restore it.
      status: flag || token?.status === 'ignored' ? 'ignored' : 'unmatched',
      flag_reason: flag, source, imported_by: userId,
    }
  })
  let added = 0
  for (const part of chunks(rows, 500)) {
    const { data, error } = await db(admin).from('crypto_wallet_transactions')
      .upsert(part, { onConflict: 'wallet_id,dedup_key', ignoreDuplicates: true }).select('id')
    if (error) return dbFail(error, 'crypto-ledger-store')
    added += ((data as any[]) ?? []).length
  }
  return done({ added, flagged })
}

async function storePositions(admin: Admin, fundId: string, wallet: any, positions: NormalizedPosition[], asOf: string, source: WalletProvider): Promise<Outcome<number>> {
  if (positions.length === 0) return done(0)
  const tokens = await ensureTokens(admin, fundId, positions.map(p => p.token))
  if (!tokens.ok) return tokens
  // Merge duplicates of one token and position (a provider can split them) before the upsert.
  const merged = new Map<string, any>()
  for (const p of positions) {
    const token = tokens.value.get(p.token.key)
    if (!token) continue
    const k = `${token.id}|${p.positionKey}`
    const prev = merged.get(k)
    if (prev) {
      prev.units = decimalSum([prev.units, p.units])
      prev.value_usd = prev.value_usd === null || p.valueUsd === null ? null : prev.value_usd + p.valueUsd
    } else {
      merged.set(k, {
        fund_id: fundId, wallet_id: wallet.id, token_id: token.id, as_of_date: asOf, position_key: p.positionKey,
        position_type: p.positionType, protocol: p.protocol, units: p.units, value_usd: p.valueUsd, price_usd: p.priceUsd,
        block_height: p.blockHeight, source,
      })
    }
  }
  // Today's reading replaces today's earlier one in full: a position closed since then must not linger.
  const { error: delErr } = await db(admin).from('crypto_wallet_positions').delete().eq('wallet_id', wallet.id).eq('as_of_date', asOf)
  if (delErr) return dbFail(delErr, 'crypto-positions-clear')
  const rows = Array.from(merged.values())
  for (const part of chunks(rows, 500)) {
    const { error } = await db(admin).from('crypto_wallet_positions').insert(part)
    if (error) return dbFail(error, 'crypto-positions-store')
  }
  return done(rows.length)
}

export interface SyncResult {
  wallet: WalletRow
  added: number
  flagged: number
  positions: number
  complete: boolean
}

/**
 * Read a wallet's new history from its provider and store it, then (once the history is complete)
 * today's positions. A long first history is read over several calls; each carries on where the
 * last stopped. Errors stay on the wallet (last_sync_error) as well as being returned.
 */
export async function syncWallet(admin: Admin, actor: WalletActor, walletId: string, opts: { fetchImpl?: FetchLike; maxPages?: number; geminiFetch?: GeminiFetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<Outcome<SyncResult>> {
  const found = await walletFor(admin, actor, walletId, 'write')
  if (!found.ok) return found
  const w = found.value
  if (w.provider !== 'zerion' && w.provider !== 'bitcoin' && w.provider !== 'gemini') {
    return fail(400, w.provider === 'csv' ? 'This wallet\'s history comes from CSV files. Import one with the CSV import.' : 'This wallet has no history provider. Set provider to zerion (EVM, Solana), bitcoin, or gemini for a Gemini account.')
  }
  if (w.provider === 'gemini') return syncGemini(admin, actor, w, opts)
  if (w.kind !== 'onchain') return fail(400, 'Only an on-chain wallet syncs from a provider.')
  const fail2 = async (message: string) => {
    await db(admin).from('crypto_wallets').update({ last_sync_error: message.slice(0, 500), updated_at: new Date().toISOString() }).eq('id', w.id)
    return fail(502, message)
  }
  try {
    let page
    if (w.provider === 'zerion') {
      const key = await zerionKey(admin, actor.fundId)
      if (!key) return fail(400, 'No Zerion API key. An admin adds one in the wallet settings (or sets ZERION_API_KEY on the deployment). Zerion has a free developer plan.')
      page = await zerionHistory({ address: w.address, chain: w.chain, apiKey: key, state: w.sync_state, historyFrom: w.history_from, maxPages: opts.maxPages, fetchImpl: opts.fetchImpl })
      const stored = await storeLegs(admin, actor.fundId, w, page.legs, 'zerion', actor.userId)
      if (!stored.ok) return stored
      let positions = 0
      if (page.complete) {
        const pos = await storePositions(admin, actor.fundId, w, await zerionPositionsNow({ address: w.address, chain: w.chain, apiKey: key, fetchImpl: opts.fetchImpl }), today(), 'zerion')
        if (!pos.ok) return pos
        positions = pos.value
      }
      return finishSync(admin, actor, w, page.state, stored.value, positions, page.complete)
    }
    page = await bitcoinHistory({ address: w.address, state: w.sync_state, maxPages: opts.maxPages, fetchImpl: opts.fetchImpl })
    const stored = await storeLegs(admin, actor.fundId, w, page.legs, 'bitcoin', actor.userId)
    if (!stored.ok) return stored
    let positions = 0
    if (page.complete) {
      const pos = await storePositions(admin, actor.fundId, w, await bitcoinPositionsNow({ address: w.address, fetchImpl: opts.fetchImpl }), today(), 'bitcoin')
      if (!pos.ok) return pos
      positions = pos.value
    }
    return finishSync(admin, actor, w, page.state, stored.value, positions, page.complete)
  } catch (e) {
    return fail2(e instanceof Error ? e.message : 'The history provider could not be read.')
  }
}

async function syncGemini(admin: Admin, actor: WalletActor, w: any, opts: { maxPages?: number; geminiFetch?: GeminiFetch; sleep?: (ms: number) => Promise<void> }): Promise<Outcome<SyncResult>> {
  const creds = await walletCredentials(admin, actor.fundId, w.id)
  if (!creds) return fail(400, 'No Gemini API key for this account. Save a read-only (Auditor) key and secret for it first.')
  try {
    const page = await geminiHistory({ creds, state: w.sync_state, historyFrom: w.history_from, maxPages: opts.maxPages, fetchImpl: opts.geminiFetch, sleep: opts.sleep })
    const stored = await storeLegs(admin, actor.fundId, w, page.legs, 'gemini', actor.userId)
    if (!stored.ok) return stored
    let positions = 0
    if (page.complete) {
      const pos = await storePositions(admin, actor.fundId, w, await geminiPositionsNow({ creds, fetchImpl: opts.geminiFetch }), today(), 'gemini')
      if (!pos.ok) return pos
      positions = pos.value
    }
    // Gemini's state is two timestamps; `next` marks a history still being read, as for the others.
    return finishSync(admin, actor, w, { ...page.state, next: page.complete ? null : 'more' } as any, stored.value, positions, page.complete)
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Gemini could not be read.'
    await db(admin).from('crypto_wallets').update({ last_sync_error: message.slice(0, 500), updated_at: new Date().toISOString() }).eq('id', w.id)
    return fail(502, message)
  }
}

async function fundKey(admin: Admin, fundId: string, create: boolean): Promise<string | null> {
  const kek = process.env.ENCRYPTION_KEY
  if (!kek) return null
  const { data: s } = await db(admin).from('fund_settings').select('encryption_key_encrypted').eq('fund_id', fundId).maybeSingle()
  if (s?.encryption_key_encrypted) return decrypt(s.encryption_key_encrypted, kek)
  if (!create) return null
  const { randomBytes } = await import('crypto')
  const dek = randomBytes(32).toString('hex')
  const { error } = await db(admin).from('fund_settings').update({ encryption_key_encrypted: encrypt(dek, kek) }).eq('fund_id', fundId)
  return error ? null : dek
}

async function walletCredentials(admin: Admin, fundId: string, walletId: string): Promise<{ key: string; secret: string } | null> {
  const { data } = await db(admin).from('crypto_wallet_credentials').select('api_key_encrypted, api_secret_encrypted').eq('fund_id', fundId).eq('wallet_id', walletId).maybeSingle()
  if (!data) return null
  const dek = await fundKey(admin, fundId, false)
  if (!dek) return null
  try { return { key: decrypt(data.api_key_encrypted, dek), secret: decrypt(data.api_secret_encrypted, dek) } } catch { return null }
}

/**
 * Save (or clear, with empty strings) an exchange account's read-only API key and secret. Admins
 * only, and kept apart from crypto_wallets (which members read), encrypted under the fund's key.
 * Saving switches the account's sync on.
 */
export async function saveWalletCredentials(admin: Admin, actor: WalletActor, input: { wallet_id?: unknown; api_key?: unknown; api_secret?: unknown }): Promise<Outcome<{ walletId: string; saved: boolean }>> {
  if (!actor.isAdmin) return fail(403, 'Only an admin can save an exchange API key.')
  const found = await walletFor(admin, actor, input.wallet_id, 'write')
  if (!found.ok) return found
  const w = found.value
  if (w.provider !== 'gemini') return fail(400, 'Only a Gemini account (provider gemini) reads from an API key.')
  const key = typeof input.api_key === 'string' ? input.api_key.trim() : ''
  const secret = typeof input.api_secret === 'string' ? input.api_secret.trim() : ''
  if (!key && !secret) {
    const { error } = await db(admin).from('crypto_wallet_credentials').delete().eq('fund_id', actor.fundId).eq('wallet_id', w.id)
    if (error) return dbFail(error, 'crypto-credentials-clear')
    await db(admin).from('crypto_wallets').update({ sync_enabled: false, updated_at: new Date().toISOString() }).eq('id', w.id)
    if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.credentials', { walletId: w.id, saved: false, via: actor.via })
    return done({ walletId: w.id, saved: false })
  }
  if (!key || !secret) return fail(400, 'Both api_key and api_secret are required (or both empty to remove them).')
  if (key.length > 200 || secret.length > 200) return fail(400, 'That key or secret is too long.')
  const dek = await fundKey(admin, actor.fundId, true)
  if (!dek) return fail(500, 'Server misconfiguration: ENCRYPTION_KEY not set')
  const { error } = await db(admin).from('crypto_wallet_credentials').upsert({
    wallet_id: w.id, fund_id: actor.fundId, api_key_encrypted: encrypt(key, dek), api_secret_encrypted: encrypt(secret, dek), updated_at: new Date().toISOString(),
  }, { onConflict: 'wallet_id' })
  if (error) return dbFail(error, 'crypto-credentials-save')
  await db(admin).from('crypto_wallets').update({ sync_enabled: true, updated_at: new Date().toISOString() }).eq('id', w.id)
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.credentials', { walletId: w.id, saved: true, via: actor.via })
  return done({ walletId: w.id, saved: true })
}

async function finishSync(admin: Admin, actor: WalletActor, w: any, state: SyncState, stored: { added: number; flagged: number }, positions: number, complete: boolean): Promise<Outcome<SyncResult>> {
  const { data, error } = await db(admin).from('crypto_wallets').update({
    sync_state: state, last_synced_at: new Date().toISOString(), last_sync_error: null, updated_at: new Date().toISOString(),
  }).eq('id', w.id).select('*').single()
  if (error) return dbFail(error, 'crypto-wallet-sync-finish')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.sync', { walletId: w.id, added: stored.added, flagged: stored.flagged, via: actor.via })
  return done({ wallet: walletOut(data), added: stored.added, flagged: stored.flagged, positions, complete })
}

/** Import a CSV of movements into a wallet (an exchange account, or any chain without a provider). */
export async function importWalletCsv(admin: Admin, actor: WalletActor, walletId: string, text: unknown): Promise<Outcome<{ added: number; flagged: number; skipped: { line: number; reason: string }[]; read: number }>> {
  const found = await walletFor(admin, actor, walletId, 'write')
  if (!found.ok) return found
  const w = found.value
  if (typeof text !== 'string' || !text.trim()) return fail(400, 'csv is required: the file\'s text.')
  if (text.length > 5_000_000) return fail(400, 'That file is too large. Split it by year.')
  const parsed = csvLegs(text, { chain: w.kind === 'exchange' ? w.chain : (w.chain === 'evm' ? 'ethereum' : w.chain), exchange: w.kind === 'exchange' ? w.chain : null })
  if (typeof parsed === 'string') return fail(400, parsed)
  const stored = await storeLegs(admin, actor.fundId, w, parsed.legs, 'csv', actor.userId)
  if (!stored.ok) return stored
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.import_csv', { walletId: w.id, read: parsed.legs.length, added: stored.value.added, via: actor.via })
  return done({ ...stored.value, skipped: parsed.skipped.slice(0, 50), read: parsed.legs.length })
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

export interface LedgerRow {
  id: string
  walletId: string
  date: string
  at: string
  txHash: string | null
  chain: string
  tokenId: string | null
  symbol: string | null
  direction: 'in' | 'out'
  units: string
  valueUsd: number | null
  isFee: boolean
  counterparty: string | null
  operation: string | null
  classification: Classification
  status: string
  flag: string | null
  flagText: string | null
  note: string | null
  /** transfer_external out: the holding this payment bought. */
  paysForCompanyId: string | null
  incomeKind: string | null
  /** The holding transactions this row produced when posted. */
  postedTxnIds: string[]
}

export interface LedgerFilter {
  wallet_id?: string
  from?: string
  to?: string
  status?: string
  classification?: string
  token_id?: string
  include_spam?: boolean
  limit?: number
  offset?: number
}

export async function listLedger(admin: Admin, actor: WalletActor, f: LedgerFilter): Promise<Outcome<{ rows: LedgerRow[]; total: number; hasMore: boolean }>> {
  const ws = await visibleWallets(admin, actor)
  if (!ws.ok) return ws
  let ids = ws.value.map(w => w.id)
  if (f.wallet_id) {
    if (!ids.includes(f.wallet_id)) return fail(404, 'Wallet not found.')
    ids = [f.wallet_id]
  }
  if (ids.length === 0) return done({ rows: [], total: 0, hasMore: false })
  if (f.from && !isDate(f.from)) return fail(400, 'from must be a date written YYYY-MM-DD.')
  if (f.to && !isDate(f.to)) return fail(400, 'to must be a date written YYYY-MM-DD.')
  const limit = Math.min(Math.max(1, Math.floor(Number(f.limit ?? 100)) || 100), 500)
  const offset = Math.max(0, Math.floor(Number(f.offset ?? 0)) || 0)
  let q = db(admin).from('crypto_wallet_transactions')
    .select('*, crypto_tokens(symbol)', { count: 'exact' })
    .eq('fund_id', actor.fundId).in('wallet_id', ids)
  if (f.from) q = q.gte('txn_date', f.from)
  if (f.to) q = q.lte('txn_date', f.to)
  if (f.status) q = q.eq('status', f.status)
  if (f.classification) q = q.eq('classification', f.classification)
  else if (!f.include_spam) q = q.neq('classification', 'spam')
  if (f.token_id) q = q.eq('token_id', f.token_id)
  const { data, error, count } = await q.order('txn_at', { ascending: false }).order('dedup_key').range(offset, offset + limit - 1)
  if (error) return dbFail(error, 'crypto-ledger-list')
  const rows = ((data as any[]) ?? []).map(ledgerOut)
  return done({ rows, total: count ?? rows.length, hasMore: (count ?? 0) > offset + rows.length })
}

function ledgerOut(r: any): LedgerRow {
  return {
    id: r.id, walletId: r.wallet_id, date: r.txn_date, at: r.txn_at, txHash: r.tx_hash, chain: r.chain, tokenId: r.token_id,
    symbol: r.crypto_tokens?.symbol ?? null, direction: r.direction, units: String(r.units), valueUsd: r.value_usd === null ? null : Number(r.value_usd),
    isFee: r.is_fee === true, counterparty: r.counterparty, operation: r.operation, classification: r.classification, status: r.status,
    flag: r.flag_reason, flagText: r.flag_reason ? FLAG_REASON_TEXT[r.flag_reason as FlagReason] ?? null : null, note: r.note,
    paysForCompanyId: r.pays_for_company_id ?? null, incomeKind: r.income_kind ?? null, postedTxnIds: Array.isArray(r.posted_txn_ids) ? r.posted_txn_ids : [],
  }
}

/**
 * Classify ledger rows, set them aside (ignored) or bring them back (unmatched), or note them. A
 * posted row is the books' and is refused. Marking a row spam also sets it aside.
 */
export async function updateLedgerRows(admin: Admin, actor: WalletActor, input: {
  ids?: unknown; classification?: unknown; status?: unknown; note?: unknown
  value_usd?: unknown; pays_for_company_id?: unknown; income_kind?: unknown
}): Promise<Outcome<{ updated: number }>> {
  const ids = Array.isArray(input.ids) ? input.ids.filter((x): x is string => typeof x === 'string') : []
  if (ids.length === 0) return fail(400, 'ids is required: the ledger rows to change.')
  if (ids.length > 500) return fail(400, 'At most 500 rows at a time.')
  const updates: Record<string, unknown> = {}
  if (input.classification !== undefined) {
    if (!(CLASSIFICATIONS as readonly string[]).includes(String(input.classification))) return fail(400, `classification must be one of: ${CLASSIFICATIONS.join(', ')}.`)
    updates.classification = input.classification
    updates.classified_by = actor.userId
    updates.classified_at = new Date().toISOString()
    if (input.classification === 'spam') updates.status = 'ignored'
  }
  if (input.status !== undefined) {
    if (input.status !== 'unmatched' && input.status !== 'ignored') return fail(400, 'status must be unmatched or ignored. Posting comes from the books.')
    if (input.status === 'unmatched' && input.classification === 'spam') return fail(400, 'A row marked spam stays set aside.')
    updates.status = input.status
  }
  if (input.note !== undefined) {
    if (input.note !== null && (typeof input.note !== 'string' || input.note.length > 2000)) return fail(400, 'note must be text of at most 2000 characters.')
    updates.note = input.note || null
  }
  if (input.value_usd !== undefined) {
    // The provider's value is a reading; a person can correct it before the row is posted.
    const v = input.value_usd === null || input.value_usd === '' ? null : Number(input.value_usd)
    if (v !== null && !(Number.isFinite(v) && v >= 0)) return fail(400, 'value_usd must be a dollar amount of zero or more.')
    updates.value_usd = v
  }
  if (input.income_kind !== undefined) {
    if (input.income_kind !== null && !['staking', 'airdrop', 'other'].includes(String(input.income_kind))) return fail(400, 'income_kind must be staking, airdrop or other.')
    updates.income_kind = input.income_kind
  }
  if (input.pays_for_company_id !== undefined) {
    if (input.pays_for_company_id === null || input.pays_for_company_id === '') updates.pays_for_company_id = null
    else {
      const { data: c, error: cErr } = await db(admin).from('companies').select('id').eq('fund_id', actor.fundId).eq('id', String(input.pays_for_company_id)).maybeSingle()
      if (cErr) return dbFail(cErr, 'crypto-ledger-pays-for')
      if (!c) return fail(404, 'That holding was not found.')
      updates.pays_for_company_id = c.id
    }
  }
  if (Object.keys(updates).length === 0) return fail(400, 'Give a classification, a status, a value, what it paid for, an income kind or a note.')
  const { data: rows, error } = await db(admin).from('crypto_wallet_transactions').select('id, wallet_id, status, classification').eq('fund_id', actor.fundId).in('id', ids)
  if (error) return dbFail(error, 'crypto-ledger-read')
  const found = (rows as any[]) ?? []
  if (found.length !== new Set(ids).size) return fail(404, 'Some of those ledger rows were not found.')
  const ws = await visibleWallets(admin, actor)
  if (!ws.ok) return ws
  const byId = new Map(ws.value.map(w => [w.id, w]))
  for (const r of found) {
    const w = byId.get(r.wallet_id)
    if (!w) return fail(404, 'Some of those ledger rows were not found.')
    if (!writes(actor, w.portfolio_group ?? null)) return fail(403, `You cannot change ${w.portfolio_group}'s wallets.`)
    if (r.status === 'posted') return fail(409, 'A posted row is part of the books. Unpost it first.')
    if (r.status === 'opening') return fail(409, 'This row is covered by the cutover\'s opening position, not posted on its own.')
    // Restoring a spam row: it comes back unclassified unless a classification is given.
    if (updates.status === 'unmatched' && r.classification === 'spam' && updates.classification === undefined) {
      updates.classification = 'unclassified'
    }
  }
  updates.updated_at = new Date().toISOString()
  const { error: upErr } = await db(admin).from('crypto_wallet_transactions').update(updates).eq('fund_id', actor.fundId).in('id', ids)
  if (upErr) return dbFail(upErr, 'crypto-ledger-update')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.classify', { rows: ids.length, ...('classification' in updates ? { classification: updates.classification } : {}), ...('status' in updates ? { status: updates.status } : {}), via: actor.via })
  return done({ updated: ids.length })
}

// ---------------------------------------------------------------------------
// Tokens, groups and composition
// ---------------------------------------------------------------------------

interface TokenUnits { tokenId: string; walletId: string; units: string }

/** Units per token per wallet from the ledger, as of a date: ins less outs, spam and set-aside rows left out. */
export async function ledgerUnits(admin: Admin, fundId: string, walletIds: string[], asOf: string): Promise<Outcome<TokenUnits[]>> {
  if (walletIds.length === 0) return done([])
  const { rows, error } = await readAll((f, t) => db(admin).from('crypto_wallet_transactions')
    .select('wallet_id, token_id, direction, units')
    .eq('fund_id', fundId).in('wallet_id', walletIds).lte('txn_date', asOf).neq('status', 'ignored').neq('classification', 'spam')
    .not('token_id', 'is', null).order('id').range(f, t), 500_000)
  if (error) return dbFail(error, 'crypto-ledger-units')
  const parts = new Map<string, string[]>()
  for (const r of rows as any[]) {
    const k = `${r.token_id}|${r.wallet_id}`
    const list = parts.get(k) ?? []
    list.push(r.direction === 'in' ? String(r.units) : `-${r.units}`)
    parts.set(k, list)
  }
  return done(Array.from(parts.entries()).map(([k, v]) => {
    const [tokenId, walletId] = k.split('|')
    return { tokenId, walletId, units: decimalSum(v) }
  }))
}

/** The latest observed positions per wallet on or before a date. */
export async function observedPositions(admin: Admin, fundId: string, walletIds: string[], asOf: string): Promise<Outcome<any[]>> {
  if (walletIds.length === 0) return done([])
  const { rows, error } = await readAll((f, t) => db(admin).from('crypto_wallet_positions').select('*')
    .eq('fund_id', fundId).in('wallet_id', walletIds).lte('as_of_date', asOf).order('as_of_date', { ascending: false }).order('id').range(f, t), 200_000)
  if (error) return dbFail(error, 'crypto-positions-read')
  const latest = new Map<string, string>()
  for (const r of rows as any[]) if (!latest.has(r.wallet_id)) latest.set(r.wallet_id, r.as_of_date)
  return done((rows as any[]).filter(r => latest.get(r.wallet_id) === r.as_of_date))
}

export interface TokenRow {
  id: string
  key: string
  chain: string
  contract: string | null
  symbol: string
  name: string | null
  status: string
  valuation: string
  verified: boolean | null
  holdingId: string | null
  holding: string | null
  groupId: string | null
  group: string | null
  notes: string | null
  /** From the ledger, across the caller's wallets. */
  units: string
  /** What the chain or exchange last reported, across the caller's wallets. */
  observedUnits: string | null
  observedValueUsd: number | null
  observedAsOf: string | null
  byWallet: { walletId: string; units: string }[]
}

export async function listTokens(admin: Admin, actor: WalletActor, opts: { as_of?: string; include_spam?: boolean; held_only?: boolean } = {}): Promise<Outcome<{ asOf: string; tokens: TokenRow[] }>> {
  const asOf = opts.as_of ?? today()
  if (!isDate(asOf)) return fail(400, 'as_of must be a date written YYYY-MM-DD.')
  const ws = await visibleWallets(admin, actor)
  if (!ws.ok) return ws
  const walletIds = ws.value.map(w => w.id)
  const [tokensRes, units, observed] = await Promise.all([
    readAll((f, t) => db(admin).from('crypto_tokens').select('*, companies(name), crypto_asset_groups(name)').eq('fund_id', actor.fundId).order('symbol').range(f, t)),
    ledgerUnits(admin, actor.fundId, walletIds, asOf),
    observedPositions(admin, actor.fundId, walletIds, asOf),
  ])
  if (tokensRes.error) return dbFail(tokensRes.error, 'crypto-tokens-list')
  if (!units.ok) return units
  if (!observed.ok) return observed
  const unitsBy = new Map<string, TokenUnits[]>()
  for (const u of units.value) unitsBy.set(u.tokenId, [...(unitsBy.get(u.tokenId) ?? []), u])
  const obsBy = new Map<string, any[]>()
  for (const p of observed.value) obsBy.set(p.token_id, [...(obsBy.get(p.token_id) ?? []), p])
  const out: TokenRow[] = []
  for (const t of tokensRes.rows as any[]) {
    if (!opts.include_spam && t.status === 'spam') continue
    const us = unitsBy.get(t.id) ?? []
    const os = obsBy.get(t.id) ?? []
    const total = decimalSum(us.map(u => u.units))
    if (opts.held_only !== false && isZero(total) && os.length === 0) continue
    const values = os.map(o => (o.value_usd === null ? null : Number(o.value_usd)))
    out.push({
      id: t.id, key: t.token_key, chain: t.chain, contract: t.contract_address, symbol: t.symbol, name: t.name, status: t.status,
      valuation: t.valuation, verified: t.verified, holdingId: t.company_id, holding: t.companies?.name ?? null,
      groupId: t.group_id, group: t.crypto_asset_groups?.name ?? null, notes: t.notes,
      units: total,
      observedUnits: os.length ? decimalSum(os.map(o => String(o.units))) : null,
      observedValueUsd: os.length && values.every(v => v !== null) ? values.reduce((s: number, v) => s + (v as number), 0) : null,
      observedAsOf: os.length ? os.map(o => o.as_of_date).sort()[0] : null,
      byWallet: us.filter(u => !isZero(u.units)).map(u => ({ walletId: u.walletId, units: u.units })),
    })
  }
  return done({ asOf, tokens: out })
}

/** Map a token to a holding and a group, set how it is valued, or set it aside. */
export async function updateToken(admin: Admin, actor: WalletActor, input: { id?: unknown; holding_id?: unknown; group_id?: unknown; valuation?: unknown; status?: unknown; notes?: unknown }): Promise<Outcome<{ id: string }>> {
  if (!writesFundWide(actor)) return fail(403, 'A token\'s mapping applies to every entity\'s wallets, so only someone who can change every entity can set it.')
  if (typeof input.id !== 'string' || !input.id) return fail(400, 'id is required: the token to change.')
  const { data: t, error } = await db(admin).from('crypto_tokens').select('id').eq('fund_id', actor.fundId).eq('id', input.id).maybeSingle()
  if (error) return dbFail(error, 'crypto-token-read')
  if (!t) return fail(404, 'Token not found.')
  const updates: Record<string, unknown> = {}
  if (input.holding_id !== undefined) {
    if (input.holding_id === null || input.holding_id === '') updates.company_id = null
    else {
      // Any holding_type: a token can be reported under a digital asset or a portfolio company's holding.
      const { data: c, error: cErr } = await db(admin).from('companies').select('id').eq('fund_id', actor.fundId).eq('id', String(input.holding_id)).maybeSingle()
      if (cErr) return dbFail(cErr, 'crypto-token-holding')
      if (!c) return fail(400, 'No holding with that id in this fund.')
      updates.company_id = c.id
    }
  }
  if (input.group_id !== undefined) {
    if (input.group_id === null || input.group_id === '') updates.group_id = null
    else {
      const { data: g, error: gErr } = await db(admin).from('crypto_asset_groups').select('id').eq('fund_id', actor.fundId).eq('id', String(input.group_id)).maybeSingle()
      if (gErr) return dbFail(gErr, 'crypto-token-group')
      if (!g) return fail(400, 'No asset group with that id in this fund.')
      updates.group_id = g.id
    }
  }
  if (input.valuation !== undefined) {
    if (!(TOKEN_VALUATIONS as readonly string[]).includes(String(input.valuation))) return fail(400, `valuation must be one of: ${TOKEN_VALUATIONS.join(', ')}.`)
    updates.valuation = input.valuation
  }
  if (input.status !== undefined) {
    if (!(TOKEN_STATUSES as readonly string[]).includes(String(input.status))) return fail(400, `status must be one of: ${TOKEN_STATUSES.join(', ')}.`)
    updates.status = input.status
  }
  if (input.notes !== undefined) {
    if (input.notes !== null && (typeof input.notes !== 'string' || input.notes.length > 2000)) return fail(400, 'notes must be text of at most 2000 characters.')
    updates.notes = input.notes || null
  }
  if (Object.keys(updates).length === 0) return fail(400, 'Give a holding_id, group_id, valuation, status or notes.')
  updates.updated_at = new Date().toISOString()
  const { error: upErr } = await db(admin).from('crypto_tokens').update(updates).eq('id', t.id).eq('fund_id', actor.fundId)
  if (upErr) return dbFail(upErr, 'crypto-token-update')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_token.update', { tokenId: t.id, fields: Object.keys(updates), via: actor.via })
  return done({ id: t.id })
}

export interface GroupRow { id: string; name: string; sortOrder: number; cashEquivalent: boolean; tokens: number }

export async function listGroups(admin: Admin, actor: WalletActor): Promise<Outcome<GroupRow[]>> {
  const [{ data, error }, tokens] = await Promise.all([
    db(admin).from('crypto_asset_groups').select('*').eq('fund_id', actor.fundId).order('sort_order').order('name'),
    readAll((f, t) => db(admin).from('crypto_tokens').select('group_id').eq('fund_id', actor.fundId).not('group_id', 'is', null).range(f, t)),
  ])
  if (error || tokens.error) return dbFail(error ?? tokens.error, 'crypto-groups-list')
  const n = new Map<string, number>()
  for (const t of tokens.rows as any[]) n.set(t.group_id, (n.get(t.group_id) ?? 0) + 1)
  return done(((data as any[]) ?? []).map(g => ({ id: g.id, name: g.name, sortOrder: g.sort_order, cashEquivalent: g.cash_equivalent === true, tokens: n.get(g.id) ?? 0 })))
}

/** Create or rename an asset group, or (remove: true) delete it; its tokens become ungrouped. */
export async function saveGroup(admin: Admin, actor: WalletActor, input: { id?: unknown; name?: unknown; sort_order?: unknown; cash_equivalent?: unknown; remove?: unknown }): Promise<Outcome<{ id: string | null }>> {
  if (!writesFundWide(actor)) return fail(403, 'Asset groups apply to every entity\'s tokens, so only someone who can change every entity can set them.')
  if (input.remove === true) {
    if (typeof input.id !== 'string') return fail(400, 'id is required to remove a group.')
    const { error } = await db(admin).from('crypto_asset_groups').delete().eq('fund_id', actor.fundId).eq('id', input.id)
    if (error) return dbFail(error, 'crypto-group-delete')
    if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_group.delete', { groupId: input.id, via: actor.via })
    return done({ id: null })
  }
  const row: Record<string, unknown> = {}
  if (input.name !== undefined) {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 80) return fail(400, 'name must be 1 to 80 characters.')
    row.name = name
  }
  if (input.sort_order !== undefined) {
    const n = Number(input.sort_order)
    if (!Number.isInteger(n)) return fail(400, 'sort_order must be a whole number.')
    row.sort_order = n
  }
  if (input.cash_equivalent !== undefined) {
    if (typeof input.cash_equivalent !== 'boolean') return fail(400, 'cash_equivalent must be true or false.')
    row.cash_equivalent = input.cash_equivalent
  }
  const isNew = !(typeof input.id === 'string' && input.id)
  if (isNew && !row.name) return fail(400, 'name is required for a new group.')
  const res = isNew
    ? await db(admin).from('crypto_asset_groups').insert({ fund_id: actor.fundId, ...row }).select('id').single()
    : await db(admin).from('crypto_asset_groups').update({ ...row, updated_at: new Date().toISOString() }).eq('fund_id', actor.fundId).eq('id', input.id as string).select('id').maybeSingle()
  if (res.error) {
    if (res.error.code === '23505') return fail(400, 'There is already a group with that name.')
    return dbFail(res.error, 'crypto-group-save')
  }
  if (!res.data) return fail(404, 'Group not found.')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_group.save', { groupId: res.data.id, via: actor.via })
  return done({ id: res.data.id })
}

export interface CompositionLine {
  key: string
  label: string
  valueUsd: number | null
  pct: number | null
  tokens: number
  /** Units and price, when the line is one token (by token). */
  units: string | null
  priceUsd: number | null
  /** The same line on compare_to, and the change since. */
  priorValueUsd?: number | null
  changeUsd?: number | null
  priorPct?: number | null
}

export const COMPOSITION_BY = ['token', 'group', 'holding', 'wallet', 'chain', 'custodian'] as const

interface CompositionAt { asOf: string; totalValueUsd: number; unvalued: string[]; valuedBy: { price: number; wallet: number }; lines: CompositionLine[] }

export interface TokenPosition {
  t: TokenRow; walletId: string; wallet: any; units: string | null; price: number | null; value: number | null; from: 'price' | 'wallet' | null
}

/** Every active token in every visible wallet on a date, with units, price and value (see composition). */
export async function tokenPositions(admin: Admin, actor: WalletActor, asOf: string): Promise<Outcome<{ asOf: string; parts: TokenPosition[] }>> {
  const tokens = await listTokens(admin, actor, { as_of: asOf })
  if (!tokens.ok) return tokens
  const ws = await visibleWallets(admin, actor)
  if (!ws.ok) return ws
  const obs = await observedPositions(admin, actor.fundId, ws.value.map(w => w.id), asOf)
  if (!obs.ok) return obs
  const { tokenPricesOn } = await import('./prices')
  const prices = await tokenPricesOn(admin, actor.fundId, Array.from(new Set(tokens.value.tokens.map(t => t.holdingId).filter((x): x is string => !!x))), asOf)
  const walletById = new Map(ws.value.map(w => [w.id, w]))
  const obsBy = new Map<string, any>()
  for (const p of obs.value) obsBy.set(`${p.token_id}|${p.wallet_id}`, p)

  // One value per token per wallet: priced from the ledger, or the wallet's own reading.
  const parts: TokenPosition[] = []
  for (const t of tokens.value.tokens) {
    if (t.status !== 'active') continue
    const price = t.valuation === 'units' && t.holdingId ? prices.get(t.holdingId) : undefined
    const walletIds = new Set<string>([...t.byWallet.map(b => b.walletId), ...obs.value.filter(p => p.token_id === t.id).map(p => p.wallet_id as string)])
    for (const walletId of Array.from(walletIds)) {
      const wallet = walletById.get(walletId)
      const units = t.byWallet.find(b => b.walletId === walletId)?.units
      const o = obsBy.get(`${t.id}|${walletId}`)
      if (price !== undefined && units !== undefined) parts.push({ t, walletId, wallet, units, price, value: Number(units) * price, from: 'price' })
      else if (o) parts.push({ t, walletId, wallet, units: units ?? String(o.units), price: null, value: o.value_usd === null ? null : Number(o.value_usd), from: o.value_usd === null ? null : 'wallet' })
      else parts.push({ t, walletId, wallet, units: units ?? null, price: null, value: null, from: null })
    }
  }
  return done({ asOf: tokens.value.asOf, parts })
}

/** On chain, or which exchange: a wallet's custodian as a key and a label. */
export function custodianOf(w: { kind?: string | null; provider?: string | null; label?: string | null } | undefined): [string, string] {
  return w?.kind === 'exchange' ? [`exchange:${w.provider ?? 'other'}`, `Exchange (${w.label || w.provider || 'other'})`] : ['onchain', 'On chain (self-custody)']
}

async function compositionAt(admin: Admin, actor: WalletActor, asOf: string, by: string): Promise<Outcome<CompositionAt>> {
  const pos = await tokenPositions(admin, actor, asOf)
  if (!pos.ok) return pos
  const parts = pos.value.parts
  const lines = new Map<string, { label: string; value: number; tokens: Set<string>; unvalued: boolean; units: string[]; price: number | null }>()
  const unvalued = new Set<string>()
  const valuedBy = { price: 0, wallet: 0 }
  for (const { t, walletId, wallet: w, units, price, value, from } of parts) {
    const custodian = custodianOf(w)
    const [key, label]: [string, string] =
      by === 'token' ? [t.id, t.symbol]
      : by === 'group' ? [t.groupId ?? '-', t.group ?? 'Ungrouped']
      : by === 'holding' ? [t.holdingId ?? '-', t.holding ?? 'Not mapped to a holding']
      : by === 'wallet' ? [walletId, w?.label || w?.address || walletId]
      : by === 'custodian' ? custodian
      : [t.chain, t.chain]
    const line = lines.get(key) ?? { label, value: 0, tokens: new Set<string>(), unvalued: false, units: [], price: null }
    if (value === null) { line.unvalued = true; unvalued.add(t.symbol) } else line.value += value
    if (from) valuedBy[from]++
    if (units !== null) line.units.push(units)
    if (price !== null) line.price = price
    line.tokens.add(t.id)
    lines.set(key, line)
  }
  const total = Array.from(lines.values()).reduce((s, l) => s + l.value, 0)
  return done({
    asOf, totalValueUsd: Math.round(total * 100) / 100, unvalued: Array.from(unvalued).sort(), valuedBy,
    lines: Array.from(lines.entries()).map(([key, l]) => ({
      key, label: l.label, valueUsd: l.unvalued && l.value === 0 ? null : Math.round(l.value * 100) / 100,
      pct: total > 0 ? Math.round((l.value / total) * 10000) / 100 : null, tokens: l.tokens.size,
      units: by === 'token' && l.units.length ? decimalSum(l.units) : null,
      priceUsd: by === 'token' ? l.price : null,
    })).sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0)),
  })
}

/** Lay an earlier composition beside a later one: each line's prior value, change and prior share. */
export function compareComposition(now: CompositionLine[], prior: CompositionLine[]): CompositionLine[] {
  const before = new Map(prior.map(l => [l.key, l]))
  const out: CompositionLine[] = now.map(l => {
    const p = before.get(l.key)
    const pv = p?.valueUsd ?? null
    return { ...l, priorValueUsd: p ? pv : 0, priorPct: p?.pct ?? null, changeUsd: l.valueUsd === null || (p && pv === null) ? null : Math.round(((l.valueUsd ?? 0) - (pv ?? 0)) * 100) / 100 }
  })
  const seen = new Set(now.map(l => l.key))
  // A line held before and gone now: shown at zero, so the change accounts for it.
  for (const p of prior) if (!seen.has(p.key)) out.push({ ...p, valueUsd: 0, pct: 0, units: p.units === null ? null : '0', priorValueUsd: p.valueUsd, priorPct: p.pct, changeUsd: p.valueUsd === null ? null : -p.valueUsd })
  return out
}

/**
 * What the token portfolio is made of on a date: by token, asset group, holding, wallet, chain or
 * custodian (on chain or which exchange), with each part's value and its share. A token is valued at
 * the ledger's units times the stored daily price of its holding on that date (the price feed); one
 * with no price that day, or valued as a whole (value_only), falls back to the wallet's own
 * valuation on its last reading. With compare_to, each line also carries its value on that date and
 * the change since.
 */
export async function composition(admin: Admin, actor: WalletActor, opts: { as_of?: string; by?: string; compare_to?: string } = {}): Promise<Outcome<CompositionAt & {
  by: string; compareTo: string | null; priorTotalValueUsd: number | null
}>> {
  const by = opts.by ?? 'group'
  if (!(COMPOSITION_BY as readonly string[]).includes(by)) return fail(400, 'by must be token, group, holding, wallet, chain or custodian.')
  const asOf = opts.as_of ?? today()
  if (!isDate(asOf)) return fail(400, 'as_of must be a date written YYYY-MM-DD.')
  if (opts.compare_to !== undefined && (!isDate(opts.compare_to) || opts.compare_to >= asOf)) return fail(400, 'compare_to must be a date written YYYY-MM-DD, before as_of.')
  const [now, prior] = await Promise.all([
    compositionAt(admin, actor, asOf, by),
    opts.compare_to ? compositionAt(admin, actor, opts.compare_to, by) : Promise.resolve(null),
  ])
  if (!now.ok) return now
  if (prior && !prior.ok) return prior
  return done({
    ...now.value, by, compareTo: opts.compare_to ?? null, priorTotalValueUsd: prior?.value.totalValueUsd ?? null,
    lines: prior ? compareComposition(now.value.lines, prior.value.lines) : now.value.lines,
  })
}

/** The wallets the daily worker syncs: on-chain, active, sync on, with a provider. */
export async function walletsDueForSync(admin: Admin): Promise<{ id: string; fund_id: string }[]> {
  const { data, error } = await db(admin).from('crypto_wallets').select('id, fund_id')
    .eq('active', true).eq('sync_enabled', true).in('provider', ['zerion', 'bitcoin', 'gemini']).is('company_id', null)
  if (error) return []
  return (data as any[]) ?? []
}
