// Basis reclasses: an entry that takes cost off a holding with no money received.
//
// An accountant's year-end adjustment sometimes reduces a holding's cost against equity or another
// non-cash account — typically "this receipt was return of capital, not a gain", booked as
// Dr Retained earnings / Cr Investment at cost. The adoption reader sees a credit to the holding's
// cost account with nothing else it recognises and reads it as an exit whose proceeds equal the
// basis. That counts the amount as money received a second time: the receipt itself was already
// adopted, from the entry that booked the cash.
//
// Converting keeps the row (its basis exited is right: the cost did go down) and sets its proceeds
// to zero, so it reports what it is: basis taken off with nothing received. Against the earlier
// gain it corrects, the holding's realized result nets to what the accountant's books show. The
// journal entry is not touched, so the trial balance and every closed year are unchanged.

import type { SupabaseClient } from '@supabase/supabase-js'
import { logActivity } from '@/lib/activity'
import { groupWriteDenial } from '@/lib/access/scope'
import { investmentKind, loadVehicleChart, type ChartAccount } from '@/lib/accounting/investment-accounts'
import { ESCROW_CODE, type ReadPosting } from '@/lib/accounting/adopt'
import { closedPeriodRanges, dateInAnyClosedPeriod } from '@/lib/accounting/periods'
import { vehicleNameById } from '@/lib/accounting/vehicle-id'
import { roundCents } from '@/lib/accounting/ledger'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { dbFail, done, fail, type Outcome } from '@/lib/service-outcome'
import type { CostTransferEditor } from '@/lib/portfolio/cost-transfer'

const n = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0 }

/**
 * The entry as a basis reclass, or null when it is not one: exactly one company's cost account,
 * netted to a credit, and every other non-zero line on an account that is not an investment
 * account, not cash, not a realized gain (pooled or a company's) and not escrow. Any of those makes
 * it a real exit, a transfer or a mark, which stay as they were read.
 */
export function readBasisReclass(postings: ReadPosting[], chart: ChartAccount[]): { companyId: string; amount: number } | null {
  const byId = new Map(chart.map(a => [a.id, a]))
  let companyId: string | null = null
  let cost = 0
  for (const p of postings) {
    const amount = roundCents(p.amount)
    if (amount === 0) continue
    const a = byId.get(p.accountId)
    if (!a) return null
    const kind = investmentKind(a)
    if (kind === 'cost' && a.companyId) {
      if (companyId && companyId !== a.companyId) return null
      companyId = a.companyId
      cost = roundCents(cost + amount)
      continue
    }
    if (kind !== null) return null
    if (a.subtype === 'cash' || a.subtype === 'realized_gain' || a.code === ESCROW_CODE) return null
  }
  if (!companyId || !(cost < 0)) return null
  return { companyId, amount: roundCents(-cost) }
}

export interface BasisReclassConversion {
  entryId: string
  entryDate: string
  vehicle: string
  amount: number
  company: { id: string; name: string }
  transactionId: string
  /** Proceeds the row reported before, and after. */
  proceedsBefore: number
  proceedsAfter: number
  dryRun: boolean
}

/**
 * Set to zero the proceeds of the one proceeds row adopted from a basis-reclass entry, keeping its
 * basis exited. Refuses unless the entry is posted, outside a closed period, reads as a basis
 * reclass (readBasisReclass) and owns exactly one proceeds row on that holding with proceeds equal
 * to basis equal to the amount, nothing in escrow, written off or received in kind, and no fund
 * register row or conversion pointing at it.
 */
export async function convertToBasisReclass(
  admin: SupabaseClient, who: CostTransferEditor, entryId: string, opts: { dryRun?: boolean } = {},
): Promise<Outcome<BasisReclassConversion>> {
  if (!entryId) return fail(400, 'entry_id is required: the journal entry the reclass was adopted from.')
  const { data: entry, error: entryError } = await (admin as any).from('journal_entries')
    .select('id, fund_id, book, status, entry_date, vehicle_id, memo, journal_postings(account_id, amount)')
    .eq('book', ACTUAL_BOOK).eq('fund_id', who.fundId).eq('id', entryId).maybeSingle()
  if (entryError) return dbFail(entryError, 'basis-reclass-convert')
  if (!entry) return fail(404, 'Journal entry not found.')
  if (entry.status !== 'posted') return fail(409, `That entry is ${entry.status}, not posted. Only a posted entry's transactions are converted.`)

  const vehicle = entry.vehicle_id ? await vehicleNameById(admin, who.fundId, entry.vehicle_id) : null
  if (!vehicle) return fail(404, 'The entry\'s entity could not be found.')
  const denied = groupWriteDenial(who.vehicleNames, vehicle)
  if (denied) return fail(403, denied)
  const closed = await closedPeriodRanges(admin, who.fundId, vehicle)
  if (dateInAnyClosedPeriod(closed, entry.entry_date)) {
    return fail(409, `The entry is dated ${entry.entry_date}, inside a closed period. Reopen the period to convert it.`)
  }

  const chart = await loadVehicleChart(admin, who.fundId, entry.vehicle_id)
  const read = readBasisReclass(((entry.journal_postings ?? []) as any[]).map(p => ({ accountId: p.account_id, amount: n(p.amount) })), chart)
  if (!read) {
    return fail(400, 'That entry is not a basis reclass: it must credit one holding\'s investment cost account against accounts that are '
      + 'not cash, a realized gain, escrow or another investment account. A real exit stays as proceeds.')
  }

  const { data: owned, error: ownedError } = await (admin as any).from('investment_transactions')
    .select('*').eq('fund_id', who.fundId).eq('adopted_entry_id', entryId)
  if (ownedError) return dbFail(ownedError, 'basis-reclass-convert')
  const rows = (owned as any[]) ?? []
  const row = rows.length === 1 && rows[0].transaction_type === 'proceeds' && rows[0].company_id === read.companyId ? rows[0] : null
  if (row && roundCents(Math.abs(n(row.cost_basis_exited))) === read.amount && n(row.proceeds_received) === 0) {
    return fail(409, 'That entry is already a basis reclass: its proceeds are zero.')
  }
  const matches = row
    && roundCents(Math.abs(n(row.cost_basis_exited))) === read.amount
    && roundCents(n(row.proceeds_received)) === read.amount
    && n(row.proceeds_escrow) === 0 && n(row.proceeds_written_off) === 0 && n(row.consideration_in_kind) === 0
  if (!matches) {
    const found = rows.length === 0 ? 'no transactions' : rows.map(r => r.transaction_type).join(' and ')
    return fail(409, `That entry owns ${found}, not the one proceeds row at ${read.amount.toFixed(2)} (proceeds equal to basis) that a `
      + 'reclass read as an exit leaves. Nothing was changed.')
  }

  const [navs, events, conversions] = await Promise.all([
    (admin as any).from('fund_nav_statements').select('id').eq('fund_id', who.fundId).eq('investment_transaction_id', row.id).limit(1),
    (admin as any).from('fund_capital_events').select('id').eq('fund_id', who.fundId).eq('investment_transaction_id', row.id).limit(1),
    (admin as any).from('investment_transactions').select('id').eq('fund_id', who.fundId).eq('converts_from_txn_id', row.id).limit(1),
  ])
  if (navs.error || events.error || conversions.error) return fail(500, 'Links to this transaction could not be checked, so nothing was changed. Try again.')
  if ((navs.data ?? []).length || (events.data ?? []).length) {
    return fail(409, 'The fund register (a capital notice or NAV statement) points at this transaction. Change it there first.')
  }
  if ((conversions.data ?? []).length) return fail(409, 'A conversion converts from this transaction. Re-point it first.')

  const { data: company } = await (admin as any).from('companies').select('id, name').eq('fund_id', who.fundId).eq('id', read.companyId).maybeSingle()
  const plan: BasisReclassConversion = {
    entryId, entryDate: entry.entry_date, vehicle, amount: read.amount,
    company: { id: read.companyId, name: company?.name ?? 'Investment' },
    transactionId: row.id,
    proceedsBefore: roundCents(n(row.proceeds_received)),
    proceedsAfter: 0,
    dryRun: !!opts.dryRun,
  }
  if (opts.dryRun) return done(plan)

  const label = entry.memo ? `"${entry.memo}"` : entryId
  const note = `Basis reclass adopted from journal entry ${label} (${entry.entry_date}): cost reduced with no proceeds received.`
  const { error: updateError } = await (admin as any).from('investment_transactions')
    .update({ proceeds_received: 0, proceeds_per_share: null, original_proceeds_received: null, original_proceeds_per_share: null, notes: note })
    .eq('fund_id', who.fundId).eq('id', row.id)
  if (updateError) return dbFail(updateError, 'basis-reclass-convert-update')
  if (who.userId) logActivity(admin, who.fundId, who.userId, 'investment.basis_reclass_convert', { entryId, transactionId: row.id })
  return done(plan)
}
