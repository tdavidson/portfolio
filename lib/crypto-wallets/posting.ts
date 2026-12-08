// Posting wallet movements to the books, and taking them back.
//
// The rules are in ./posting-plan.ts (pure, tested). This file loads what the plan needs, works out
// each exit's cost basis from the fund's lot method at the moment it posts (so a sale after a
// purchase earlier in the same run uses that purchase), writes the holding transactions, and books
// each one's journal entry through draftEntryForTransaction, exactly as a hand-recorded transaction
// is booked. One on-chain transaction posts whole or not at all: a failure part-way removes what
// that transaction had written.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { logActivity } from '@/lib/activity'
import { draftEntryForTransaction } from '@/lib/accounting/from-portfolio'
import { deleteInvestmentTransaction } from '@/lib/portfolio/transaction-edit'
import { isLotMethod, proposeBasisForNewDisposal, type LotMethod } from '@/lib/portfolio/lots'
import { db, isDate, readAll, visibleWallets, writes, type WalletActor } from './service'
import { groupRows, planGroup, type PlanGroup, type PlanLine, type PlanRow, type PlanToken, type PlanWallet } from './posting-plan'

type Admin = SupabaseClient

export interface PostingSelection {
  ids?: unknown
  wallet_id?: unknown
  from?: unknown
  to?: unknown
}

export interface PostingPreview {
  groups: (PlanGroup & { walletLabel: string | null; holdingNames: Record<string, string> })[]
  ready: number
  blocked: number
}

export interface PostingResult {
  posted: number
  rowsPosted: number
  transactions: number
  failed: { key: string; date: string; walletLabel: string | null; problem: string }[]
  warnings: string[]
}

const MAX_ROWS = 2000

interface Loaded {
  rows: PlanRow[]
  wallets: Map<string, PlanWallet>
  tokens: Map<string, PlanToken>
  holdingNames: Map<string, string>
  ownAddresses: Map<string, string | null>
  /** Entity → its cutover date; rows on or before it are covered by the opening position. */
  cutovers: Map<string, string>
}

function toPlanRow(r: any): PlanRow {
  return {
    id: r.id, walletId: r.wallet_id, txHash: r.tx_hash, date: r.txn_date, direction: r.direction, units: String(r.units),
    valueUsd: r.value_usd === null || r.value_usd === undefined ? null : Number(r.value_usd), isFee: r.is_fee === true,
    classification: r.classification, status: r.status, tokenId: r.token_id, counterparty: r.counterparty,
    paysForCompanyId: r.pays_for_company_id ?? null, incomeKind: r.income_kind ?? null,
  }
}

/**
 * The rows a selection names, with every other row of the same on-chain transactions (a swap's
 * other side and its gas post with it even when only one row was picked).
 */
async function load(admin: Admin, actor: WalletActor, sel: PostingSelection, statuses: string[]): Promise<Outcome<Loaded>> {
  const ws = await visibleWallets(admin, actor)
  if (!ws.ok) return ws
  const visible = new Map<string, any>(ws.value.map(w => [w.id, w]))
  const ids = Array.isArray(sel.ids) ? sel.ids.filter((x): x is string => typeof x === 'string') : []
  if (ids.length > MAX_ROWS) return fail(400, `At most ${MAX_ROWS} rows at a time.`)
  if (sel.from !== undefined && sel.from !== null && !isDate(sel.from)) return fail(400, 'from must be a date written YYYY-MM-DD.')
  if (sel.to !== undefined && sel.to !== null && !isDate(sel.to)) return fail(400, 'to must be a date written YYYY-MM-DD.')
  if (ids.length === 0 && !sel.wallet_id) return fail(400, 'Name the rows (ids) or a wallet (wallet_id, with from and to if you like).')
  let walletIds = Array.from(visible.keys())
  if (sel.wallet_id) {
    if (!visible.has(String(sel.wallet_id))) return fail(404, 'Wallet not found.')
    walletIds = [String(sel.wallet_id)]
  }
  if (walletIds.length === 0) return fail(404, 'No wallets.')

  let picked: any[]
  if (ids.length > 0) {
    const { data, error } = await db(admin).from('crypto_wallet_transactions').select('*').eq('fund_id', actor.fundId).in('id', ids).in('wallet_id', walletIds)
    if (error) return dbFail(error, 'crypto-posting-load')
    picked = (data as any[]) ?? []
    if (picked.length === 0) return fail(404, 'None of those rows were found.')
  } else {
    const got = await readAll((a, b) => {
      let q = db(admin).from('crypto_wallet_transactions').select('*').eq('fund_id', actor.fundId).in('wallet_id', walletIds).in('status', statuses)
      if (sel.from) q = q.gte('txn_date', sel.from)
      if (sel.to) q = q.lte('txn_date', sel.to)
      return q.order('txn_date').order('id').range(a, b)
    }, MAX_ROWS)
    if (got.error) return dbFail(got.error, 'crypto-posting-load')
    picked = got.rows
  }

  // Bring in the rest of each transaction.
  const hashes = Array.from(new Set(picked.filter(r => r.tx_hash).map(r => r.tx_hash as string)))
  const byId = new Map<string, any>(picked.map(r => [r.id, r]))
  for (let i = 0; i < hashes.length; i += 200) {
    const { data, error } = await db(admin).from('crypto_wallet_transactions').select('*')
      .eq('fund_id', actor.fundId).in('wallet_id', Array.from(new Set(picked.map(r => r.wallet_id)))).in('tx_hash', hashes.slice(i, i + 200))
    if (error) return dbFail(error, 'crypto-posting-load')
    for (const r of (data as any[]) ?? []) if (picked.some(p => p.wallet_id === r.wallet_id && p.tx_hash === r.tx_hash)) byId.set(r.id, r)
  }
  const rows = Array.from(byId.values()).map(toPlanRow)

  const tokenIds = Array.from(new Set(rows.map(r => r.tokenId).filter((x): x is string => !!x)))
  const tokens = new Map<string, PlanToken>()
  for (let i = 0; i < tokenIds.length; i += 200) {
    const { data, error } = await db(admin).from('crypto_tokens').select('id, symbol, company_id, status').eq('fund_id', actor.fundId).in('id', tokenIds.slice(i, i + 200))
    if (error) return dbFail(error, 'crypto-posting-tokens')
    for (const t of (data as any[]) ?? []) tokens.set(t.id, { id: t.id, symbol: t.symbol, companyId: t.company_id, status: t.status })
  }
  const { data: companies, error: cErr } = await db(admin).from('companies').select('id, name').eq('fund_id', actor.fundId)
  if (cErr) return dbFail(cErr, 'crypto-posting-companies')
  const holdingNames = new Map<string, string>(((companies as any[]) ?? []).map(c => [c.id, c.name ?? 'Holding']))
  // Every wallet of the fund, seen or not, decides whether a counterparty is the fund's own.
  const { data: all, error: wErr } = await db(admin).from('crypto_wallets').select('id, address, portfolio_group').eq('fund_id', actor.fundId)
  if (wErr) return dbFail(wErr, 'crypto-posting-wallets')
  const ownAddresses = new Map<string, string | null>()
  for (const w of (all as any[]) ?? []) if (w.address) ownAddresses.set(String(w.address).toLowerCase(), w.portfolio_group ?? null)
  const wallets = new Map<string, PlanWallet>()
  for (const w of ws.value) wallets.set(w.id, { id: w.id, vehicle: w.portfolio_group ?? null, label: w.label ?? null, address: w.address })
  // Before the cutover migration is pasted the table is missing: no cutovers.
  const { data: cuts } = await db(admin).from('crypto_cutovers').select('portfolio_group, cutover_date').eq('fund_id', actor.fundId)
  const cutovers = new Map<string, string>(((cuts as any[]) ?? []).map(c => [c.portfolio_group, c.cutover_date]))
  return done({ rows, wallets, tokens, holdingNames, ownAddresses, cutovers })
}

function describe(loaded: Loaded, g: PlanGroup) {
  const names: Record<string, string> = {}
  for (const l of g.lines) names[l.companyId] = loaded.holdingNames.get(l.companyId) ?? 'Holding'
  return { ...g, walletLabel: loaded.wallets.get(g.walletId)?.label ?? null, holdingNames: names }
}

function plan(loaded: Loaded): PlanGroup[] {
  const ctx = { wallets: loaded.wallets, tokens: loaded.tokens, holdingNames: loaded.holdingNames, ownAddresses: loaded.ownAddresses }
  return groupRows(loaded.rows).map(rows => {
    const g = planGroup(rows, ctx)
    const cut = g.vehicle ? loaded.cutovers.get(g.vehicle) : undefined
    if (!g.problem && cut && g.date <= cut) {
      return { ...g, lines: [], noEntry: false, problem: `${g.vehicle} cut over to per-token holdings on ${cut}, and its opening position already covers this. Set it aside.` }
    }
    return g
  })
}

/** What posting the selection would write, and what stops each transaction that cannot post. */
export async function previewPosting(admin: Admin, actor: WalletActor, sel: PostingSelection): Promise<Outcome<PostingPreview>> {
  const loaded = await load(admin, actor, sel, ['unmatched'])
  if (!loaded.ok) return loaded
  const groups = plan(loaded.value).filter(g => g.problem !== 'Nothing here is waiting to be posted.')
  return done({
    groups: groups.map(g => describe(loaded.value, g)),
    ready: groups.filter(g => !g.problem).length,
    blocked: groups.filter(g => g.problem).length,
  })
}

async function lotMethod(admin: Admin, fundId: string): Promise<LotMethod> {
  const { data } = await db(admin).from('fund_settings').select('lot_method').eq('fund_id', fundId).maybeSingle()
  return isLotMethod(data?.lot_method) ? data.lot_method : 'fifo'
}

function txnRow(actor: WalletActor, vehicle: string, date: string, line: PlanLine, basis: number | null, walletLabel: string | null) {
  const base = {
    fund_id: actor.fundId, company_id: line.companyId, portfolio_group: vehicle, transaction_date: date,
    notes: `${line.memo} (${walletLabel ?? 'wallet'})`,
  }
  if (line.kind === 'investment') {
    return { ...base, transaction_type: 'investment', shares_acquired: line.units, investment_cost: line.cost, consideration_in_kind: line.inKind || null, fee_amount: line.fee || null }
  }
  if (line.kind === 'proceeds') {
    return { ...base, transaction_type: 'proceeds', shares_acquired: line.units, proceeds_received: line.gross, cost_basis_exited: basis ?? 0, consideration_in_kind: line.inKind || null }
  }
  return { ...base, transaction_type: 'income', shares_acquired: line.units, income_kind: line.incomeKind === 'other' ? 'other' : line.incomeKind, income_settlement: 'in_kind', income_amount: line.amount }
}

/** Post every ready transaction in the selection; report the ones that could not post and why. */
/** opts.status 'draft' records the holding transactions and stages their entries in the journal for a person to post. */
export async function postLedgerRows(admin: Admin, actor: WalletActor, sel: PostingSelection, opts: { status?: 'posted' | 'draft' } = {}): Promise<Outcome<PostingResult>> {
  const loaded = await load(admin, actor, sel, ['unmatched'])
  if (!loaded.ok) return loaded
  const groups = plan(loaded.value).filter(g => g.problem !== 'Nothing here is waiting to be posted.')
  const method = await lotMethod(admin, actor.fundId)
  const editor = { fundId: actor.fundId, userId: actor.userId, vehicleNames: actor.scope.writableNames }
  const history = new Map<string, any[]>()
  const historyFor = async (companyId: string, vehicle: string): Promise<any[]> => {
    const key = `${companyId}|${vehicle}`
    if (!history.has(key)) {
      const { data } = await db(admin).from('investment_transactions').select('*').eq('fund_id', actor.fundId).eq('company_id', companyId).eq('portfolio_group', vehicle)
      history.set(key, (data as any[]) ?? [])
    }
    return history.get(key)!
  }

  const out: PostingResult = { posted: 0, rowsPosted: 0, transactions: 0, failed: [], warnings: [] }
  for (const g of groups) {
    const walletLabel = loaded.value.wallets.get(g.walletId)?.label ?? null
    const failWith = (problem: string) => out.failed.push({ key: g.key, date: g.date, walletLabel, problem })
    if (g.problem) { failWith(g.problem); continue }
    if (!writes(actor, g.vehicle)) { failWith(`You can read ${g.vehicle} but not change its books.`); continue }

    const written: { id: string; companyId: string; rowIds: string[] }[] = []
    let problem: string | null = null
    for (const line of g.lines) {
      let basis: number | null = null
      if (line.kind === 'proceeds') {
        const txns = await historyFor(line.companyId, g.vehicle!)
        const proposed = proposeBasisForNewDisposal(txns, method, line.units, g.date)
        if (proposed.unmatchedUnits > 1e-9) {
          problem = `${loaded.value.holdingNames.get(line.companyId) ?? 'A holding'} has fewer units on the books on ${g.date} than this transaction sends out `
            + `(${proposed.unmatchedUnits.toLocaleString('en-US', { maximumFractionDigits: 8 })} short). Post the purchase or income that brought them in first, or record the cutover.`
          break
        }
        basis = Math.round(proposed.basis * 100) / 100
      }
      const row = txnRow(actor, g.vehicle!, g.date, line, basis, walletLabel)
      const { data: inserted, error } = await db(admin).from('investment_transactions').insert(row).select('*').single()
      if (error || !inserted) { problem = `A holding transaction could not be saved: ${error?.message ?? 'unknown error'}.`; break }
      written.push({ id: inserted.id, companyId: line.companyId, rowIds: line.rowIds })
      ;(await historyFor(line.companyId, g.vehicle!)).push(inserted)
      const ledger = await draftEntryForTransaction(admin, actor.fundId, actor.userId, inserted, loaded.value.holdingNames.get(line.companyId) ?? 'Holding', { status: opts.status ?? 'posted' })
      if (!ledger.drafted && !(ledger as any).nothingToBook) { problem = ledger.reason ?? 'The journal entry could not be booked.'; break }
      if (ledger.drafted && ledger.posted === false && ledger.reason) out.warnings.push(`${g.date}: entry kept as a draft. ${ledger.reason}`)
      if ((ledger as any).warning) out.warnings.push(`${g.date}: ${(ledger as any).warning}`)
    }

    if (problem) {
      // Take back what this transaction wrote, newest first, so nothing half-posted remains.
      for (const w of written.slice().reverse()) {
        const undone = await deleteInvestmentTransaction(admin, editor, w.companyId, w.id)
        if (!undone.ok) out.warnings.push(`${g.date}: a partly posted holding transaction could not be removed (${undone.error}). Delete it from the holding by hand.`)
        const h = history.get(`${w.companyId}|${g.vehicle}`)
        if (h) history.set(`${w.companyId}|${g.vehicle}`, h.filter(t => t.id !== w.id))
      }
      failWith(problem)
      continue
    }

    // Every row of the transaction is posted; each keeps the transactions it produced (a move between
    // own wallets produces none). Unposting any row takes back the whole transaction.
    const now = new Date().toISOString()
    for (const rowId of g.rowIds) {
      const own = written.filter(w => w.rowIds.includes(rowId)).map(w => w.id)
      const isLive = loaded.value.rows.find(r => r.id === rowId)
      if (!isLive || isLive.status !== 'unmatched' || isLive.classification === 'spam') continue
      const { error } = await db(admin).from('crypto_wallet_transactions').update({
        status: 'posted', posted_txn_ids: own,
        posted_at: now, posted_by: actor.userId,
      }).eq('fund_id', actor.fundId).eq('id', rowId)
      if (error) out.warnings.push(`${g.date}: a row was posted but could not be marked (${error.message}).`)
      else out.rowsPosted++
    }
    out.posted++
    out.transactions += written.length
  }
  if (actor.userId && out.posted > 0) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.post', { groups: out.posted, transactions: out.transactions, via: actor.via })
  return done(out)
}

/**
 * Take posted rows back off the books: delete the holding transactions they produced (each retracts
 * its journal entry, and a closed period refuses), then return the rows to unmatched. The whole
 * on-chain transaction comes back together.
 */
export async function unpostLedgerRows(admin: Admin, actor: WalletActor, sel: PostingSelection): Promise<Outcome<{ unposted: number; transactionsRemoved: number; failed: { date: string; problem: string }[] }>> {
  const loaded = await load(admin, actor, sel, ['posted'])
  if (!loaded.ok) return loaded
  const editor = { fundId: actor.fundId, userId: actor.userId, vehicleNames: actor.scope.writableNames }
  const groups = groupRows(loaded.value.rows.filter(r => r.status === 'posted'))
  const { data: raw, error } = await db(admin).from('crypto_wallet_transactions').select('id, posted_txn_ids')
    .eq('fund_id', actor.fundId).in('id', groups.flat().map(r => r.id))
  if (error) return dbFail(error, 'crypto-unpost-load')
  const txnIdsOf = new Map<string, string[]>(((raw as any[]) ?? []).map(r => [r.id, Array.isArray(r.posted_txn_ids) ? r.posted_txn_ids : []]))
  let unposted = 0, removed = 0
  const failed: { date: string; problem: string }[] = []
  for (const rows of groups) {
    const vehicle = loaded.value.wallets.get(rows[0].walletId)?.vehicle ?? null
    if (!writes(actor, vehicle)) { failed.push({ date: rows[0].date, problem: `You can read ${vehicle ?? 'this entity'} but not change its books.` }); continue }
    const ids = Array.from(new Set(rows.flatMap(r => txnIdsOf.get(r.id) ?? [])))
    const { data: txns } = ids.length
      ? await db(admin).from('investment_transactions').select('id, company_id, created_at').eq('fund_id', actor.fundId).in('id', ids)
      : { data: [] }
    let problem: string | null = null
    // Newest first: an exit's basis was worked out after the purchases before it.
    for (const t of ((txns as any[]) ?? []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))) {
      const r = await deleteInvestmentTransaction(admin, editor, t.company_id, t.id)
      if (!r.ok) { problem = r.error; break }
      removed++
    }
    if (problem) { failed.push({ date: rows[0].date, problem }); continue }
    const { error: uErr } = await db(admin).from('crypto_wallet_transactions')
      .update({ status: 'unmatched', posted_txn_ids: [], posted_at: null, posted_by: null, journal_entry_id: null })
      .eq('fund_id', actor.fundId).in('id', rows.map(r => r.id))
    if (uErr) { failed.push({ date: rows[0].date, problem: uErr.message }); continue }
    unposted += rows.length
  }
  if (actor.userId && unposted > 0) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.unpost', { rows: unposted, via: actor.via })
  return done({ unposted, transactionsRemoved: removed, failed })
}
