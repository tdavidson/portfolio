// The cutover: an entity that carried its tokens as one lump holding moves to one holding per
// token on a date.
//
//   1. The lump's remaining cost is transferred to each token holding (cost transfers: no cash, no
//      gain). A cash-equivalent holding (every token in a cash-equivalent group, such as
//      Stablecoins) takes cost equal to its value, since a stablecoin's cost is its face; the rest
//      is split among the other holdings by value (allocateCutoverCost).
//   2. Each token holding is marked to its value on the date (units × the stored price, or the
//      wallet's own valuation, or a value the person gives), so it opens at fair value.
//   3. When the whole cost moved, the lump's accumulated marks are reversed, leaving it at zero.
//   4. Ledger rows dated on or before the date are covered by that opening position (status
//      'opening') rather than posted one by one.
//
// A holding that already carries its own transactions on the entity (a portfolio company whose
// tokens were never part of the lump) takes no cost: its tokens are already on the books.
//
// One cutover per entity, recorded in crypto_cutovers with everything it wrote, so it can be shown
// and undone.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { logActivity } from '@/lib/activity'
import { recordCostTransfer } from '@/lib/portfolio/cost-transfer'
import { remainingCostAt } from '@/lib/portfolio/distribution-cost-recovery'
import { deleteInvestmentTransaction } from '@/lib/portfolio/transaction-edit'
import { draftEntryForTransaction } from '@/lib/accounting/from-portfolio'
import { ensureInvestmentAccounts } from '@/lib/accounting/investments'
import { changeEntryState } from '@/lib/accounting/journal-state'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { decimalSum, isZero } from './normalize'
import { allocate } from './posting-plan'
import { cashEquivalentHoldings } from './presentation'
import { tokenPricesOn } from './prices'
import { db, isDate, ledgerUnits, observedPositions, writes, type WalletActor } from './service'

type Admin = SupabaseClient

const r2 = (n: number) => Math.round(n * 100) / 100

export interface CutoverInput {
  vehicle?: unknown
  date?: unknown
  /** The lump holding the cost comes from; none for an entity starting fresh. */
  source_company_id?: unknown
  /** Values the person gives for holdings with no price on the date, by holding id. */
  values?: unknown
  /** Leave the lump's marks alone even if all its cost moves (rare: the lump also held something else). */
  keep_source_marks?: unknown
}

export interface CutoverLine {
  companyId: string
  holding: string
  symbols: string[]
  units: string
  price: number | null
  value: number | null
  valueFrom: 'price' | 'wallet' | 'given' | null
  cost: number
  /** Already on the entity's books before the date: takes no cost and is not marked. */
  alreadyHeld: boolean
  /** Every token in a cash-equivalent group (stablecoins): takes cost at face, its value on the date. */
  cashEquivalent: boolean
  /**
   * An already-held stablecoin holding whose books record fewer units than the wallets hold (it
   * was received in kind before the date, and the lump held more of the same coin): the units the
   * books do not carry yet. They take cost at face from the lump; value and cost are for them only.
   */
  topUpUnits?: string
}

/**
 * Units each holding's books carry on the date, for holdings whose rows all record units and that
 * have sold nothing (a sale's units are not on the proceeds row). Others are left out: their book
 * units cannot be read, so they take no top-up.
 */
export function bookUnitsByHolding(rows: { company_id: string; transaction_type: string; shares_acquired: number | null; investment_cost: number | null }[]): Map<string, number> {
  const out = new Map<string, number>()
  const unreadable = new Set<string>()
  for (const r of rows) {
    const t = r.transaction_type
    if (t === 'unrealized_gain_change' || t === 'round_info') continue
    const acquires = t === 'investment' || (t === 'cost_transfer' && Number(r.investment_cost ?? 0) > 0)
    if (!acquires || r.shares_acquired == null) { unreadable.add(r.company_id); continue }
    out.set(r.company_id, (out.get(r.company_id) ?? 0) + Number(r.shares_acquired))
  }
  for (const id of unreadable) out.delete(id)
  return out
}

/**
 * Split the lump's cost among the holdings taking it. Cash-equivalent holdings take their value
 * (face), scaled down pro rata if together they are worth more than the cost; whatever is left is
 * split among the others by value (equally when none has a value). With no other holding, the
 * leftover goes to the cash-equivalent ones by value, so the whole cost always moves.
 */
export function allocateCutoverCost(cost: number, takers: { value: number; cashEquivalent: boolean }[]): number[] {
  const parts = takers.map(() => 0)
  if (takers.length === 0 || !(cost > 0)) return parts
  const cashIdx = takers.map((t, i) => (t.cashEquivalent ? i : -1)).filter(i => i >= 0)
  const otherIdx = takers.map((t, i) => (t.cashEquivalent ? -1 : i)).filter(i => i >= 0)
  if (cashIdx.length === 0 || otherIdx.length === 0) {
    const total = takers.reduce((s, t) => s + t.value, 0)
    return allocate(cost, takers.map(t => (total > 0 ? t.value : 1)))
  }
  const face = r2(cashIdx.reduce((s, i) => s + takers[i].value, 0))
  const toCash = Math.min(face, r2(cost))
  allocate(toCash, cashIdx.map(i => takers[i].value)).forEach((p, k) => { parts[cashIdx[k]] = p })
  const rest = r2(cost - toCash)
  const otherTotal = otherIdx.reduce((s, i) => s + takers[i].value, 0)
  allocate(rest, otherIdx.map(i => (otherTotal > 0 ? takers[i].value : 1))).forEach((p, k) => { parts[otherIdx[k]] = p })
  return parts
}

export interface CutoverPlan {
  vehicle: string
  date: string
  source: { id: string; name: string; cost: number; marks: number } | null
  lines: CutoverLine[]
  costMoved: number
  rowsCovered: number
  unmapped: string[]
  problems: string[]
}

async function plan(admin: Admin, actor: WalletActor, input: CutoverInput): Promise<Outcome<CutoverPlan>> {
  const vehicle = typeof input.vehicle === 'string' ? input.vehicle.trim() : ''
  if (!vehicle) return fail(400, 'vehicle is required: the entity whose tokens move to per-token holdings.')
  if (!isDate(input.date)) return fail(400, 'date is required, written YYYY-MM-DD.')
  const date = input.date
  if (!writes(actor, vehicle)) return fail(403, 'You cannot change that entity\'s books.')
  const sourceId = typeof input.source_company_id === 'string' && input.source_company_id ? input.source_company_id : null
  const given: Record<string, number> = {}
  if (input.values && typeof input.values === 'object') {
    for (const [k, v] of Object.entries(input.values as Record<string, unknown>)) {
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0) return fail(400, 'Each value must be a dollar amount of zero or more.')
      given[k] = n
    }
  }

  const { data: wallets, error: wErr } = await db(admin).from('crypto_wallets').select('id').eq('fund_id', actor.fundId).eq('portfolio_group', vehicle).is('company_id', null)
  if (wErr) return dbFail(wErr, 'crypto-cutover-wallets')
  const walletIds = ((wallets as any[]) ?? []).map(w => w.id as string)
  if (walletIds.length === 0) return fail(404, `${vehicle} has no wallet accounts.`)

  const [units, observed, tokensRes, companiesRes, rowsRes] = await Promise.all([
    ledgerUnits(admin, actor.fundId, walletIds, date),
    observedPositions(admin, actor.fundId, walletIds, date),
    db(admin).from('crypto_tokens').select('id, symbol, company_id, status, valuation, crypto_asset_groups(cash_equivalent)').eq('fund_id', actor.fundId),
    db(admin).from('companies').select('id, name').eq('fund_id', actor.fundId),
    db(admin).from('crypto_wallet_transactions').select('id', { count: 'exact', head: true })
      .eq('fund_id', actor.fundId).in('wallet_id', walletIds).eq('status', 'unmatched').lte('txn_date', date),
  ])
  if (!units.ok) return units
  if (!observed.ok) return observed
  if (tokensRes.error) return dbFail(tokensRes.error, 'crypto-cutover-tokens')
  if (companiesRes.error) return dbFail(companiesRes.error, 'crypto-cutover-companies')
  const names = new Map<string, string>(((companiesRes.data as any[]) ?? []).map(c => [c.id, c.name ?? 'Holding']))
  const tokens = new Map<string, any>(((tokensRes.data as any[]) ?? []).map(t => [t.id, t]))
  const cashHoldings = cashEquivalentHoldings((tokensRes.data as any[]) ?? [])
  if (sourceId && !names.has(sourceId)) return fail(404, 'The lump holding was not found.')

  // Units per holding, from the ledger.
  const unitParts = new Map<string, string[]>()
  const symbols = new Map<string, Set<string>>()
  const unmapped = new Set<string>()
  for (const u of units.value) {
    if (isZero(u.units)) continue
    const t = tokens.get(u.tokenId)
    if (!t || t.status !== 'active') continue
    if (!t.company_id) { unmapped.add(t.symbol); continue }
    if (t.company_id === sourceId) continue
    unitParts.set(t.company_id, [...(unitParts.get(t.company_id) ?? []), u.units])
    symbols.set(t.company_id, (symbols.get(t.company_id) ?? new Set()).add(t.symbol))
  }
  // The wallet's own valuation, per holding, for what has no stored price.
  const walletValue = new Map<string, number | null>()
  for (const p of observed.value) {
    const t = tokens.get(p.token_id)
    if (!t?.company_id || t.status !== 'active') continue
    const prev = walletValue.get(t.company_id)
    walletValue.set(t.company_id, p.value_usd === null || prev === null ? null : (prev ?? 0) + Number(p.value_usd))
    if (!unitParts.has(t.company_id) && t.company_id !== sourceId) { unitParts.set(t.company_id, []); symbols.set(t.company_id, new Set([t.symbol])) }
  }
  const holdingIds = Array.from(unitParts.keys())
  const prices = await tokenPricesOn(admin, actor.fundId, holdingIds, date)

  // Holdings the entity already carries.
  const { data: prior, error: pErr } = await db(admin).from('investment_transactions').select('company_id, transaction_type, shares_acquired, investment_cost')
    .eq('fund_id', actor.fundId).eq('portfolio_group', vehicle).lte('transaction_date', date).in('company_id', holdingIds.length ? holdingIds : ['00000000-0000-0000-0000-000000000000'])
  if (pErr) return dbFail(pErr, 'crypto-cutover-prior')
  const held = new Set(((prior as any[]) ?? []).map(r => r.company_id as string))
  const bookUnits = bookUnitsByHolding((prior as any[]) ?? [])

  const problems: string[] = []
  const lines: CutoverLine[] = holdingIds.map(id => {
    const u = decimalSum(unitParts.get(id) ?? [])
    const price = prices.get(id) ?? null
    let value: number | null = null
    let valueFrom: CutoverLine['valueFrom'] = null
    if (given[id] !== undefined) { value = r2(given[id]); valueFrom = 'given' }
    else if (price !== null && !isZero(u)) { value = r2(Number(u) * price); valueFrom = 'price' }
    else if (walletValue.has(id) && walletValue.get(id) !== null) { value = r2(walletValue.get(id)!); valueFrom = 'wallet' }
    const line: CutoverLine = { companyId: id, holding: names.get(id) ?? 'Holding', symbols: Array.from(symbols.get(id) ?? []).sort(), units: u, price, value, valueFrom, cost: 0, alreadyHeld: held.has(id), cashEquivalent: cashHoldings.has(id) }
    // A stablecoin holding already on the books (received in kind before the date) takes the
    // units beyond what its books carry, at face, from the lump.
    const booked = bookUnits.get(id)
    if (line.alreadyHeld && line.cashEquivalent && booked !== undefined && price !== null && given[id] === undefined) {
      const extra = Number(u) - booked
      if (extra > 0.000001) {
        line.topUpUnits = String(Math.round(extra * 1e8) / 1e8)
        line.value = r2(extra * price)
        line.valueFrom = 'price'
      } else {
        line.value = null
        line.valueFrom = null
      }
    }
    return line
  }).sort((a, b) => (b.value ?? 0) - (a.value ?? 0))

  for (const l of lines) {
    if (!l.alreadyHeld && l.value === null) problems.push(`${l.holding} (${l.symbols.join(', ')}) has no value on ${date}. Fetch prices for the date, or give a value.`)
  }
  if (unmapped.size > 0) problems.push(`Some tokens held on ${date} are not mapped to a holding: ${Array.from(unmapped).sort().join(', ')}. Map them (or set them aside) first.`)

  let source: CutoverPlan['source'] = null
  let costMoved = 0
  if (sourceId) {
    const cost = await remainingCostAt(admin, actor.fundId, sourceId, vehicle, date)
    const marks = await sourceMarks(admin, actor.fundId, vehicle, sourceId, names.get(sourceId)!, date)
    source = { id: sourceId, name: names.get(sourceId)!, cost, marks }
    const takers = lines.filter(l => (!l.alreadyHeld || l.topUpUnits) && l.value !== null)
    if (cost > 0 && takers.length > 0) {
      const parts = allocateCutoverCost(cost, takers.map(l => ({ value: l.value ?? 0, cashEquivalent: l.cashEquivalent })))
      takers.forEach((l, i) => { l.cost = parts[i] })
      costMoved = cost
    }
    if (cost <= 0) problems.push(`${source.name} carries no cost on ${vehicle} on ${date}, so there is nothing to transfer.`)
  }
  return done({ vehicle, date, source, lines, costMoved: r2(costMoved), rowsCovered: rowsRes.count ?? 0, unmapped: Array.from(unmapped).sort(), problems })
}

/** The lump's accumulated marks on the entity at the date (its unrealized and FX balances in the ledger). */
async function sourceMarks(admin: Admin, fundId: string, vehicle: string, companyId: string, name: string, date: string): Promise<number> {
  const accounts = await ensureInvestmentAccounts(admin, fundId, vehicle, [{ id: companyId, name }])
  const a = accounts.get(companyId)
  if (!a) return 0
  const ids = [a.unrealizedId, a.fxId].filter(Boolean)
  const { data } = await db(admin).from('journal_postings').select('amount, journal_entries!inner(entry_date, status)').eq('book', ACTUAL_BOOK)
    .eq('fund_id', fundId).in('account_id', ids).eq('journal_entries.status', 'posted').lte('journal_entries.entry_date', date)
  return r2(((data as any[]) ?? []).reduce((s, p) => s + Number(p.amount ?? 0), 0))
}

export async function previewTokenCutover(admin: Admin, actor: WalletActor, input: CutoverInput): Promise<Outcome<CutoverPlan & { existing: any | null }>> {
  const p = await plan(admin, actor, input)
  if (!p.ok) return p
  const { data: existing } = await db(admin).from('crypto_cutovers').select('*').eq('fund_id', actor.fundId).eq('portfolio_group', p.value.vehicle).maybeSingle()
  return done({ ...p.value, existing: existing ?? null })
}

export async function getTokenCutovers(admin: Admin, actor: WalletActor): Promise<Outcome<any[]>> {
  const { data, error } = await db(admin).from('crypto_cutovers').select('*').eq('fund_id', actor.fundId).order('cutover_date')
  if (error) return dbFail(error, 'crypto-cutover-list')
  const names = actor.scope.vehicleNames
  return done(((data as any[]) ?? []).filter(c => names === null || names.includes(c.portfolio_group)))
}

/** Apply the cutover as previewed. Refused while anything in the preview is a problem. */
export async function applyTokenCutover(admin: Admin, actor: WalletActor, input: CutoverInput): Promise<Outcome<{ cutoverId: string; plan: CutoverPlan; warnings: string[] }>> {
  if (!actor.userId) return fail(401, 'A cutover is recorded by a person.')
  const p = await plan(admin, actor, input)
  if (!p.ok) return p
  const plan_ = p.value
  if (plan_.problems.length > 0) return fail(409, `The cutover cannot be applied yet. ${plan_.problems.join(' ')}`, { plan: plan_ })
  const { data: existing } = await db(admin).from('crypto_cutovers').select('id, cutover_date').eq('fund_id', actor.fundId).eq('portfolio_group', plan_.vehicle).maybeSingle()
  if (existing) return fail(409, `${plan_.vehicle} already cut over on ${existing.cutover_date}. Undo that one first.`)
  const { data: vw } = await db(admin).from('crypto_wallets').select('id').eq('fund_id', actor.fundId).eq('portfolio_group', plan_.vehicle).is('company_id', null)
  const { count: postedBefore } = await db(admin).from('crypto_wallet_transactions').select('id', { count: 'exact', head: true })
    .eq('fund_id', actor.fundId).eq('status', 'posted').lte('txn_date', plan_.date).in('wallet_id', ((vw as any[]) ?? []).map(w => w.id))
  // A row already posted is on the books; the opening position would count it a second time.
  if ((postedBefore ?? 0) > 0) return fail(409, `${postedBefore} ledger row(s) on or before ${plan_.date} are already posted. Unpost them first: the cutover's opening position covers them.`)

  const who = { fundId: actor.fundId, userId: actor.userId, vehicleNames: actor.scope.writableNames }
  const entryIds: string[] = []
  const txnIds: string[] = []
  const warnings: string[] = []
  const undo = async () => { await undoWrites(admin, actor, plan_.vehicle, entryIds, txnIds) }

  // 1. Cost transfers.
  if (plan_.source) {
    for (const l of plan_.lines.filter(x => x.cost > 0)) {
      const r = await recordCostTransfer(admin, who, {
        fromCompanyId: plan_.source.id, toCompanyId: l.companyId, amount: l.cost, date: plan_.date, vehicle: plan_.vehicle,
        memo: `Cutover to per-token holdings: ${plan_.source.name} to ${l.holding}`,
      })
      if (!r.ok) { await undo(); return fail(r.status, `The cutover stopped at ${l.holding}: ${r.error} Nothing was kept.`) }
      entryIds.push(r.value.entryId)
      // The units arrive with the cost, so the lots (and every later sale's basis) start here.
      const target = r.value.transactions.find(t => t.company_id === l.companyId)
      const arriving = l.topUpUnits ?? l.units
      if (target && !isZero(arriving)) await db(admin).from('investment_transactions').update({ shares_acquired: Number(arriving) }).eq('id', target.id)
    }
  }

  // 2. Marks to value on the date, for every holding that took cost (or starts fresh with units).
  const mark = async (companyId: string, name: string, delta: number, price: number | null, note: string): Promise<string | null> => {
    if (Math.abs(delta) < 0.005) return null
    const { data: t, error } = await db(admin).from('investment_transactions').insert({
      fund_id: actor.fundId, company_id: companyId, portfolio_group: plan_.vehicle, transaction_date: plan_.date,
      transaction_type: 'unrealized_gain_change', unrealized_value_change: r2(delta), valuation_change_source: 'mark',
      current_share_price: price, notes: note,
    }).select('*').single()
    if (error || !t) return `A mark on ${name} could not be saved.`
    txnIds.push(t.id)
    const ledger = await draftEntryForTransaction(admin, actor.fundId, actor.userId, t, name)
    if (!ledger.drafted) return `The mark on ${name} could not be booked: ${ledger.reason}`
    if (ledger.posted === false && ledger.reason) warnings.push(`The mark on ${name} was kept as a draft. ${ledger.reason}`)
    return null
  }
  for (const l of plan_.lines.filter(x => !x.alreadyHeld && x.value !== null)) {
    const problem = await mark(l.companyId, l.holding, (l.value ?? 0) - l.cost, l.price, `Cutover: opening value of ${l.symbols.join(', ')}`)
    if (problem) { await undo(); return fail(409, `${problem} Nothing was kept.`) }
  }
  // 3. The lump's marks come off once all its cost has gone.
  if (plan_.source && plan_.source.marks !== 0 && input.keep_source_marks !== true) {
    const problem = await mark(plan_.source.id, plan_.source.name, -plan_.source.marks, null, 'Cutover: the lump\'s marks reversed, its tokens now held one by one')
    if (problem) { await undo(); return fail(409, `${problem} Nothing was kept.`) }
  }

  // 4. Record it, and cover the rows on or before the date.
  const { data: rec, error: recErr } = await db(admin).from('crypto_cutovers').insert({
    fund_id: actor.fundId, portfolio_group: plan_.vehicle, cutover_date: plan_.date, source_company_id: plan_.source?.id ?? null,
    cost_moved: plan_.costMoved, entry_ids: entryIds, txn_ids: txnIds, lines: plan_.lines, created_by: actor.userId,
  }).select('id').single()
  if (recErr || !rec) { await undo(); return dbFail(recErr, 'crypto-cutover-record') }
  const { data: ws } = await db(admin).from('crypto_wallets').select('id').eq('fund_id', actor.fundId).eq('portfolio_group', plan_.vehicle).is('company_id', null)
  const { error: covErr } = await db(admin).from('crypto_wallet_transactions').update({ status: 'opening' })
    .eq('fund_id', actor.fundId).in('wallet_id', ((ws as any[]) ?? []).map(w => w.id)).eq('status', 'unmatched').lte('txn_date', plan_.date)
  if (covErr) warnings.push('The cutover was recorded, but the ledger rows before it could not be marked as covered. Run it again to retry.')
  logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.cutover', { vehicle: plan_.vehicle, date: plan_.date, costMoved: plan_.costMoved, via: actor.via })
  return done({ cutoverId: rec.id, plan: plan_, warnings })
}

async function undoWrites(admin: Admin, actor: WalletActor, vehicle: string, entryIds: string[], txnIds: string[]): Promise<string[]> {
  const problems: string[] = []
  const who = { fundId: actor.fundId, userId: actor.userId, vehicleNames: actor.scope.writableNames }
  for (const id of txnIds.slice().reverse()) {
    const { data: t } = await db(admin).from('investment_transactions').select('company_id').eq('id', id).maybeSingle()
    if (!t) continue
    const r = await deleteInvestmentTransaction(admin, who, t.company_id, id)
    if (!r.ok) problems.push(r.error)
  }
  if (entryIds.length > 0) {
    const vehicleId = await vehicleIdByName(admin, actor.fundId, vehicle)
    for (const id of entryIds.slice().reverse()) {
      // A cost transfer is its journal entry: voiding it takes both holdings' sides with it.
      const r = await changeEntryState(admin, {
        fundId: actor.fundId, role: 'admin', userId: actor.userId ?? '', mayTouchInvestments: async () => true,
      }, vehicle, vehicleId, { id, action: 'void', reason: 'Wallet cutover undone' })
      if (r.status >= 400) problems.push(String(r.body.error ?? 'A cost transfer could not be voided.'))
    }
  }
  return problems
}

/** Undo an entity's cutover: void its cost transfers, remove its marks, and uncover its rows. Admins only. */
export async function undoTokenCutover(admin: Admin, actor: WalletActor, input: { vehicle?: unknown }): Promise<Outcome<{ undone: boolean; problems: string[] }>> {
  if (!actor.isAdmin) return fail(403, 'Only an admin can undo a cutover: it voids posted cost transfers.')
  const vehicle = typeof input.vehicle === 'string' ? input.vehicle : ''
  if (!writes(actor, vehicle)) return fail(403, 'You cannot change that entity\'s books.')
  const { data: c, error } = await db(admin).from('crypto_cutovers').select('*').eq('fund_id', actor.fundId).eq('portfolio_group', vehicle).maybeSingle()
  if (error) return dbFail(error, 'crypto-cutover-undo')
  if (!c) return fail(404, `${vehicle} has no cutover.`)
  const problems = await undoWrites(admin, actor, vehicle, c.entry_ids ?? [], c.txn_ids ?? [])
  if (problems.length > 0) return fail(409, `The cutover was not fully undone: ${problems.join(' ')}`)
  const { data: ws } = await db(admin).from('crypto_wallets').select('id').eq('fund_id', actor.fundId).eq('portfolio_group', vehicle)
  await db(admin).from('crypto_wallet_transactions').update({ status: 'unmatched' }).eq('fund_id', actor.fundId).in('wallet_id', ((ws as any[]) ?? []).map(w => w.id)).eq('status', 'opening')
  await db(admin).from('crypto_cutovers').delete().eq('id', c.id)
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.cutover_undo', { vehicle, via: actor.via })
  return done({ undone: true, problems })
}
