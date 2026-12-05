import { loadResolvedCommitments } from './terms'
// Period close — the ONE place where P&L is allocated to partners' capital.
//
// Expense/income/valuation entries are booked simply (Dr expense / Cr cash). They
// never touch a capital account. Closing a period allocates that period's P&L to
// each partner and locks the books.
//
// WHY ONE ENTRY PER CATEGORY, not one for net income:
// a capital account's roll-forward lines are driven by the journal entry's
// source_type, and source_type is per-ENTRY, not per-posting. A single
// "net income" allocation would land entirely in one bucket and the statement of
// changes in partners' capital would lose the distinction between management fees,
// expenses, operating income, and marks. So the close posts one balanced entry per
// category, each tagged with the source_type that maps to its roll-forward line.
//
// THE BRIDGE. Each allocation is offset to 3200 Undistributed earnings, so the
// P&L accounts stay open (a YTD income statement still reports) while capital
// accounts pick up their share. The bridge exactly cancels the double-count, so the
// balance sheet keeps balancing:
//   equity = capital accounts + bridge + open P&L = net assets, always.
//
// REOPENING. Every entry a close posts carries source_ref = `close:<periodId>`.
// Reopening voids exactly those entries — nothing else — so a mistake is reversible
// without hand-unwinding fifteen capital postings.

import { recordAudit } from '@/lib/audit/events'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPostedLedger, loadOwnership, loadEntityNames, fetchAllRows } from './load'
import { cashTransferEntryIds, openingCashBefore, summarizeBankRec } from './bank'
import type { FundPosition } from '@/lib/portfolio/fof-metrics'
import { loadFofData, ledgerCarryingByHolding } from '@/lib/portfolio/fof-load'
import { fofCloseIssues, companiesWithPendingNotices } from '@/lib/portfolio/fof-valuation'
import { quoteCloseIssues, type PriceFeed, type PriceObservation, type QuotedPosition } from '@/lib/portfolio/quotes'
import { latestQuotesAsOf } from '@/lib/portfolio/quote-read'
import { walletLedgerCloseWarnings } from '@/lib/crypto-wallets/close-check'
import { walletCloseIssues, walletFromRow, balanceFromRow, type Wallet, type WalletBalance } from '@/lib/portfolio/wallets'
import { holdersAsOf, walletsForEntity } from '@/lib/portfolio/holding-entities'
import { lotIssues, isLotMethod, type LotMethod } from '@/lib/portfolio/lots'
import { buildSoiPositions, type SoiCompany } from './soi'
import { fundCurrency } from './currency'
import { accountIdByCode, ensureCapitalAccounts, persistEntriesTogether, persistEntry, reviveVoidedEntries } from './persist'
import { allocateAmountCumulatively } from './allocation'
import { postingsInPeriod } from './statements'
import { computeCapitalAccounts, bucketForSourceType, emptyAccount, type CapitalAccount } from './capital-account'
import { closedPeriodRanges } from './periods'
import { buildCarryEntry, buildAssociateMarkupEntry } from './entries'
import { associateMembers, lookThroughAccount } from './look-through'
import { loadCapitalPostings } from './capital-source'
import { gpLinksFor, associatePosition, loadOwnershipBasis } from './gp-economics'
import { loadCarryTerms, carryAccrual } from './carry'
import { bookClawbackAtFundEnd } from './carry-clawback'
import { carryAccrualInputs, runsPerLp } from '@portfolio/fund-engine'
import { loadNotes, noteAccruals } from './note-interest'
import { ensureInvestmentAccounts } from './investments'
import { accountBalances } from './ledger'
import { balanceSheet, keepsRetainedEarnings, trialBalance } from './statements'
import { carriesOwnAllocation, loadAllocationSkips, setGeneratedAllocationStatus } from './continuous-allocation'
import { isExternalBookSource } from './quickbooks/sources'
import { loadCloseEntrySuggestions, type CloseEntrySuggestion } from './close-suggestions'

const NOTE_INTEREST_INCOME = '4110'
import {
  loadAllocationBasis, loadPartnerTerms, loadCommitmentEvents,
  allocationWeights,
  type AllocationBasis, type AllocationCategory,
} from './terms'
import { exportLedgerText } from './text-ledger-run'
import { withCloseCache } from './close-cache-scope'
import { forgetRows, forgetTailPostings } from './close-cache'
import { isMissingSchema, prepareCloseBundle, storeCloseBundle } from './close-bundle'
import type { CloseBundle } from '@portfolio/fund-engine'
import { vehicleIdByName } from './vehicle-id'
import { loadStrandedCapital } from './pooled-capital-check'
import { roundCents } from './ledger'
import type { Account, JournalEntry, Posting } from './types'
import { ACTUAL_BOOK } from './books'
import { closesToOwnerEquity } from '@/lib/vehicle-kinds'
import { vehicleKindByName } from './vehicle-domain'
import { ownerCloseEntries } from './close-owner'
import { ownerNoun } from './vocab'

/** The undistributed-earnings bridge. */
const BRIDGE_CODE = '3200'

/**
 * Which roll-forward line a P&L account allocates to, keyed by the account's
 * subtype. The value is the journal source_type, which `bucketForSourceType` maps
 * to a capital-account line. Anything unrecognized falls back by account type, so
 * a new account can never silently drop out of the allocation.
 */
const SUBTYPE_TO_SOURCE: Record<string, string> = {
  management_fee: 'management_fee',
  // Offsets, waivers and rebates reduce the fee, so the partners bear them as they bear the fee.
  management_fee_offset: 'management_fee',
  management_fee_waiver: 'management_fee',
  management_fee_rebate: 'management_fee',
  partnership_expense: 'partnership_expense',
  organizational_expense: 'organizational_expense',
  interest_expense: 'partnership_expense', // an expense of the partnership; same line
  operating_expense: 'partnership_expense',
  realized_gain: 'realized_gain',
  unrealized: 'valuation',
  // Currency translation (4300) used to fall through to 'income' and reach partners as operating
  // income. It is its own roll-forward line (bucketForSourceType: fx_revaluation → fxTranslation).
  fx_translation: 'fx_revaluation',
  interest_income: 'income',
  portfolio_income: 'income',
  equity_method: 'income',
}

function sourceTypeFor(account: Account): string {
  const mapped = account.subtype ? SUBTYPE_TO_SOURCE[account.subtype] : undefined
  if (mapped) return mapped
  return account.type === 'expense' ? 'partnership_expense' : 'income'
}

export interface CloseCategory {
  sourceType: string
  label: string
  /** Net effect on partners' capital: positive increases capital. */
  capitalEffect: number
  accounts: { code: string; name: string; amount: number }[]
  lines: { lpEntityId: string; name: string; amount: number; exactAmount: number }[]
}

async function allocationResiduals(
  admin: SupabaseClient,
  fundId: string,
  vehicleId: string,
  beforeDate: string,
): Promise<Map<string, number>> {
  // Paged, both: a monthly close writes a row per category per partner, so the rounding history
  // passes PostgREST's 1000-row cap quickly, and a truncated read carries the wrong residuals.
  const periods = await fetchAllRows<any>((from, to) => admin.from('fiscal_periods' as any)
    .select('id')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .eq('status', 'closed')
    .lt('period_end', beforeDate)
    .order('id', { ascending: true })
    .range(from, to))
  const periodIds = periods.map(period => period.id as string)
  if (periodIds.length === 0) return new Map()
  const rows: any[] = []
  for (let i = 0; i < periodIds.length; i += 200) {
    const chunk = periodIds.slice(i, i + 200)
    rows.push(...await fetchAllRows<any>((from, to) => admin.from('close_allocation_rounding' as any)
      .select('id, source_type, lp_entity_id, exact_amount, posted_amount')
      .eq('fund_id', fundId)
      .eq('vehicle_id', vehicleId)
      .in('fiscal_period_id', chunk)
      .order('id', { ascending: true })
      .range(from, to)))
  }
  const residuals = new Map<string, number>()
  for (const row of rows) {
    const key = `${row.source_type}:${row.lp_entity_id}`
    residuals.set(key, (residuals.get(key) ?? 0) + Number(row.exact_amount) - Number(row.posted_amount))
  }
  return residuals
}

export interface ClosePreview {
  periodStart: string
  periodEnd: string
  /** Net income for the period — the sum of every category's capital effect. */
  netIncome: number
  categories: CloseCategory[]
  /** Basis used to split each category across partners. */
  basis: AllocationBasis
  /**
   * 'partners' allocates each category across the partners by basis — a fund. 'owner' rolls net
   * income into a single equity account with no allocation — a management company or an
   * individual (lib/vehicle-kinds.ts closesToOwnerEquity). Categories carry no partner lines
   * in owner mode.
   */
  mode: 'partners' | 'owner'
  /**
   * P&L in the period that was already allocated when its entries were POSTED (continuous
   * allocation). The close does not allocate it again; shown so a month whose entries were all
   * allocated on posting doesn't read as "no activity".
   */
  allocatedOnPosting: { entries: number; netIncome: number }
  /**
   * Owner-mode books that keep retained earnings (QuickBooks-style): the close posts nothing into
   * capital. Net income stays in the P&L and rolls into retained earnings on the balance sheet at
   * the year end, and the member accounts keep their own balances. The close only locks the period.
   */
  retainedEarnings: boolean
  warnings: string[]
}

const CATEGORY_LABELS: Record<string, string> = {
  management_fee: 'Management fees',
  partnership_expense: 'Partnership expenses',
  organizational_expense: 'Organizational expenses',
  realized_gain: 'Net realized gain / (loss)',
  valuation: 'Net unrealized gain / (loss)',
  fx_revaluation: 'Foreign currency translation',
  income: 'Operating income',
}

/**
 * What closing this period would allocate, without writing anything. This is the
 * preview the user approves — and the same computation the close itself runs.
 */
export async function previewClose(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  periodStart: string,
  periodEnd: string,
  shadowResiduals?: Map<string, number>,
): Promise<ClosePreview | { error: string }> {
  if (!periodStart || !periodEnd || periodStart > periodEnd) {
    return { error: 'A valid period start and end are required' }
  }
  const existing = await closedPeriodRanges(admin, fundId, group)
  if (existing.some(p => periodStart <= p.period_end && periodEnd >= p.period_start)) {
    return { error: 'This period overlaps an already-closed period — reopen it first' }
  }

  // Read up to the period end only. Nothing the preview computes looks past it: the basis is taken
  // at the period end, the allocation is the period's own P&L, the gap check looks before the start,
  // and an entry's allocation status is read from its own lines. Later entries were dead weight on
  // every month of a re-close.
  //
  // The rounding carried from earlier closes is read alongside, though owner-mode books (known
  // only once the kind is in) have no use for it: one small read beats a round trip in sequence.
  const residualsRead = shadowResiduals ? null : vehicleIdByName(admin, fundId, group)
    .then(id => id ? allocationResiduals(admin, fundId, id, periodStart) : new Map<string, number>())
    .then(ok => ({ ok }), (failed: unknown) => ({ failed }))
  const [{ accounts, capitalPostings, sourcedPostings }, owners, names, basis, terms, commitmentEvents, kind] = await Promise.all([
    loadPostedLedger(admin, fundId, group, periodEnd),
    loadOwnership(admin, fundId, group),
    loadEntityNames(admin, fundId, group),
    loadAllocationBasis(admin, fundId, group),
    loadPartnerTerms(admin, fundId, group),
    loadCommitmentEvents(admin, fundId, group),
    vehicleKindByName(admin, fundId, group),
  ])

  const warnings: string[] = []

  // OWNER MODE. A management company or an individual has no partners: net income rolls into
  // one equity account and there is nothing to split, so the partner basis below is not
  // loaded into anything and its "nobody to allocate to" refusal does not apply.
  const ownerMode = closesToOwnerEquity(kind)
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  let priorResiduals: Map<string, number>
  if (shadowResiduals) priorResiduals = shadowResiduals
  else if (ownerMode || !vehicleId) priorResiduals = new Map<string, number>()
  else {
    const read = await residualsRead!
    if ('failed' in read) return { error: `Could not read the rounding carried from earlier closes: ${(read.failed as any)?.message ?? String(read.failed)}` }
    priorResiduals = read.ok
  }

  // The basis amount per partner, as of the PERIOD END — not today. Closing an old
  // period must use the commitments (or balances) that were in force then.
  let basisAmounts: { lpEntityId: string; basisAmount: number }[]
  if (basis === 'capital_balance') {
    const balances = computeCapitalAccounts(capitalPostings, { end: periodEnd })
    basisAmounts = Array.from(balances.entries()).map(([lpEntityId, a]) => ({ lpEntityId, basisAmount: a.ending }))
  } else {
    // The close is ledger-only, so source is 'ledger' and positions never apply — this is
    // resolveCommitmentMap's events-if-any-positive-else-scalar core, as of the period end.
    // Old periods must use the commitments in force THEN. Warn only when there is no event
    // history at all (migration not pushed), since we then silently rely on the scalar.
    if (commitmentEvents.length === 0 && !ownerMode) {
      warnings.push('No commitment history found — falling back to each partner’s current commitment. Push the commitment-events migration to allocate historical periods correctly.')
    }
    basisAmounts = Array.from(
      (await loadResolvedCommitments(admin, fundId, group, periodEnd)).entries()
    ).map(([lpEntityId, commitment]) => ({ lpEntityId, basisAmount: commitment }))
  }

  const eligible = ownerMode ? [] : basisAmounts.filter(b => b.basisAmount > 0)
  if (!ownerMode && eligible.length === 0) {
    return { error: basis === 'capital_balance'
      ? 'No partner has a positive capital balance at the period end — nothing to allocate on'
      : 'No partners with a commitment — nothing to allocate to' }
  }

  // New entries are allocated when posted. Close only catches legacy/unallocated P&L, making
  // the migration safe for existing books while preventing a second allocation.
  //
  // "Allocated" has to be read in full. PostgREST returns at most 1000 rows, and a vehicle with
  // more allocated entries than that used to look as if the rest had never been allocated — and
  // the close allocated them again. Paged, and a failed read refuses the preview rather than
  // reading as "nothing allocated".
  //
  // Only the period's entries are asked about: every use below is cut to the period
  // (postingsInPeriod, which also keeps undated postings), so an allocation row for an entry
  // outside it changes nothing. A vehicle's whole allocation table runs to tens of thousands of
  // rows, and reading it page by page was most of each month's close.
  const periodEntryIds = Array.from(new Set(
    postingsInPeriod(sourcedPostings, periodStart, periodEnd).map(p => p.entryId),
  ))
  let allocatedRows: any[]
  let skips: Map<string, string>
  try {
    [allocatedRows, skips] = await Promise.all([
      vehicleId ? allocationRowsFor(admin, fundId, vehicleId, periodEntryIds) : Promise.resolve([]),
      vehicleId ? loadAllocationSkips(admin, fundId, vehicleId) : Promise.resolve(new Map<string, string>()),
    ])
  } catch (error) {
    return { error: `Could not read which entries are already allocated, so nothing was allocated: ${(error as any)?.message ?? String(error)}` }
  }
  const allocatedSourceIds = new Set(allocatedRows.map(row => row.source_entry_id as string))
  const pnlAccounts = accounts.filter(a => a.type === 'income' || a.type === 'expense')
  const pnlById = new Map(pnlAccounts.map(a => [a.id, a]))

  // Entries the catch-up must leave alone even though no allocation row points at them:
  //   - posted with allocation off ('allocation_off' skip): imports whose books already carry
  //     the partner capital lines, or never split income by partner;
  //   - carrying their own allocation lines (a compound entry, ACCOUNTING.md 4–7) — recorded
  //     as a skip on posting, and recognised here from the ledger for entries posted before that;
  //   - imported (QuickBooks / Carta) with no allocation and no record of how they were posted.
  //     Those predate the skip record, and the close cannot tell an import posted with allocation
  //     off from one posted before allocation-on-posting existed. Allocating one whose source books
  //     already carried the capital lines doubles every partner's share, so they are reported,
  //     never allocated silently.
  const accountById = new Map(accounts.map(a => [a.id, a]))
  const postingsByEntry = new Map<string, typeof sourcedPostings>()
  for (const p of sourcedPostings) {
    const list = postingsByEntry.get(p.entryId) ?? []
    list.push(p)
    postingsByEntry.set(p.entryId, list)
  }
  const selfAllocated = new Set<string>()
  const allocationOff = new Set<string>()
  const unmarkedImports = new Set<string>()
  for (const [entryId, lines] of postingsByEntry) {
    if (allocatedSourceIds.has(entryId)) continue
    const skip = skips.get(entryId)
    if (skip === 'allocation_off') allocationOff.add(entryId)
    else if (skip === 'self_allocated' || carriesOwnAllocation(lines, accountById)) selfAllocated.add(entryId)
    else if (isExternalBookSource(lines[0].sourceType) && lines.some(l => pnlById.has(l.accountId))) unmarkedImports.add(entryId)
  }
  const unallocatedPostings = sourcedPostings.filter(posting => !allocatedSourceIds.has(posting.entryId)
    && !selfAllocated.has(posting.entryId) && !allocationOff.has(posting.entryId) && !unmarkedImports.has(posting.entryId))
  const inPeriod = postingsInPeriod(unallocatedPostings, periodStart, periodEnd)

  // Group the period's P&L by category. `amount` is the debit-side sum, so an
  // expense is positive and income is negative.
  const byCategory = new Map<string, Map<string, number>>()
  for (const p of inPeriod) {
    const acct = pnlById.get(p.accountId)
    if (!acct) continue
    const cat = sourceTypeFor(acct)
    const perAccount = byCategory.get(cat) ?? new Map<string, number>()
    perAccount.set(acct.id, roundCents((perAccount.get(acct.id) ?? 0) + p.amount))
    byCategory.set(cat, perAccount)
  }

  const categories: CloseCategory[] = []
  for (const [sourceType, perAccount] of Array.from(byCategory.entries())) {
    const debitSide = roundCents(Array.from(perAccount.values()).reduce((s, v) => s + v, 0))
    // Capital rises when income exceeds expense; debit-side is the opposite sign.
    const capitalEffect = roundCents(-debitSide)
    if (capitalEffect === 0) continue

    // Owner mode: the category rolls into one equity account, no lines to split.
    let lines: CloseCategory['lines'] = []
    if (!ownerMode) {
      // Terms are per CATEGORY: a partner excluded from management fee still bears its
      // share of expenses and still receives its share of gains.
      const weights = allocationWeights(eligible, terms, sourceType as AllocationCategory)
      if (weights.length === 0) {
        warnings.push(`No partner participates in ${CATEGORY_LABELS[sourceType] ?? sourceType} — it cannot be allocated and will be skipped.`)
        continue
      }
      const excluded = eligible.length - weights.length
      if (excluded > 0) {
        warnings.push(`${excluded} partner(s) excluded from ${CATEGORY_LABELS[sourceType] ?? sourceType}; their share is redistributed across the rest.`)
      }
      lines = allocateAmountCumulatively(
        capitalEffect,
        weights,
        new Map(weights.map(weight => [weight.lpEntityId, priorResiduals.get(`${sourceType}:${weight.lpEntityId}`) ?? 0])),
      ).map(line => ({
        ...line,
        name: names.get(line.lpEntityId) ?? line.lpEntityId,
        amount: roundCents(line.amount),
      }))
    }

    categories.push({
      sourceType,
      label: CATEGORY_LABELS[sourceType] ?? sourceType,
      capitalEffect,
      accounts: Array.from(perAccount.entries())
        .map(([id, amount]) => {
          const a = pnlById.get(id)!
          return { code: a.code, name: a.name, amount: roundCents(amount) }
        })
        .filter(a => a.amount !== 0),
      lines,
    })
  }

  const netIncome = roundCents(categories.reduce((s, c) => s + c.capitalEffect, 0))
  // A self-allocated entry was allocated on posting too — by its own lines.
  const allocatedInPeriod = postingsInPeriod(
    sourcedPostings.filter(p => allocatedSourceIds.has(p.entryId) || selfAllocated.has(p.entryId)), periodStart, periodEnd,
  ).filter(p => pnlById.has(p.accountId))
  const allocatedOnPosting = {
    entries: new Set(allocatedInPeriod.map(p => p.entryId)).size,
    netIncome: roundCents(-allocatedInPeriod.reduce((s, p) => s + p.amount, 0)),
  }
  const leftAlone = (ids: Set<string>) => {
    const lines = postingsInPeriod(sourcedPostings.filter(p => ids.has(p.entryId)), periodStart, periodEnd)
      .filter(p => pnlById.has(p.accountId))
    return { entries: new Set(lines.map(p => p.entryId)).size, net: roundCents(-lines.reduce((s, p) => s + p.amount, 0)) }
  }
  const off = leftAlone(allocationOff)
  if (off.entries > 0) {
    warnings.push(`${off.entries} entr${off.entries === 1 ? 'y' : 'ies'} in this period (net income ${off.net.toFixed(2)}) ${off.entries === 1 ? 'was' : 'were'} posted with partner allocation turned off. The close leaves ${off.entries === 1 ? 'it' : 'them'} unallocated, as posted.`)
  }
  const imports = leftAlone(unmarkedImports)
  if (imports.entries > 0) {
    warnings.push(
      `${imports.entries} imported (QuickBooks or Carta) entr${imports.entries === 1 ? 'y' : 'ies'} in this period (net income ${imports.net.toFixed(2)}) ${imports.entries === 1 ? 'has' : 'have'} no partner allocation and no record of how ${imports.entries === 1 ? 'it was' : 'they were'} posted. ` +
      `The close does not allocate imports on its own: if the source books already carry each partner's capital lines, nothing is needed; if not, unpost and post ${imports.entries === 1 ? 'it' : 'them'} again with allocation on.`
    )
  }
  if (categories.length === 0 && allocatedOnPosting.entries === 0) {
    warnings.push('No P&L activity in this period — closing will lock the books without allocating anything.')
  }

  // Closing out of order strands P&L: any income or expense dated BEFORE this period
  // that isn't inside a closed period will never be allocated to anyone, because the
  // close only ever allocates what's inside its own window.
  const priorUnclosed = unallocatedPostings.filter(p => {
    if (!pnlById.has(p.accountId)) return false
    const d = p.entryDate
    if (!d || d >= periodStart) return false
    return !existing.some(cp => d >= cp.period_start && d <= cp.period_end)
  })
  if (priorUnclosed.length > 0) {
    const earliest = priorUnclosed.map(p => p.entryDate!).sort()[0]
    const amount = roundCents(-priorUnclosed.reduce((s, p) => s + p.amount, 0))
    warnings.push(
      `There is unallocated P&L before this period (from ${earliest}, net ${amount.toFixed(2)}) that no closed period covers. ` +
      `Close the earlier period first, or extend this one back — otherwise that income and expense is never allocated to any partner.`
    )
  }

  const retainedEarnings = ownerMode && keepsRetainedEarnings(accounts)
  return { periodStart, periodEnd, netIncome, categories, basis, mode: ownerMode ? 'owner' : 'partners', allocatedOnPosting, retainedEarnings, warnings }
}

// ---------------------------------------------------------------------------
// Closing THROUGH a date — the model you actually want
// ---------------------------------------------------------------------------
//
// Picking an arbitrary start and end lets you strand P&L in an uncovered gap. So the
// close takes only an END date: the start is DERIVED (the day after the last closed
// period, or inception), which makes gaps impossible by construction.
//
// The span is then split into CALENDAR MONTHS and each is closed as its own period.
// Closing a quarter therefore closes its three months. That isn't cosmetic: the
// allocation basis is measured at each period end, so if a partner's commitment
// changes in February, allocating Jan–Mar as one lump at March's weights would
// misallocate January. Month-by-month gets each month's ownership right, and lets you
// reopen a single month instead of a whole quarter.

/** Split [start, end] into calendar-month windows. The first and last may be partial. */
export function monthWindows(start: string, end: string): { start: string; end: string; label: string }[] {
  if (start > end) return []
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const out: { start: string; end: string; label: string }[] = []

  let cursor = new Date(`${start}T00:00:00Z`)
  const last = new Date(`${end}T00:00:00Z`)

  while (cursor <= last) {
    const y = cursor.getUTCFullYear()
    const m = cursor.getUTCMonth()
    const monthEnd = new Date(Date.UTC(y, m + 1, 0))
    const winEnd = monthEnd > last ? last : monthEnd
    out.push({
      start: iso(cursor),
      end: iso(winEnd),
      label: new Date(Date.UTC(y, m, 1)).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    })
    cursor = new Date(Date.UTC(y, m + 1, 1))
  }
  return out
}

/**
 * Where the next close starts: the day after the last closed period, or the earliest
 * posted entry if nothing has been closed yet. Null when there's nothing to close.
 */
export async function nextCloseStart(
  admin: SupabaseClient,
  fundId: string,
  group: string
): Promise<string | null> {
  const closed = await closedPeriodRanges(admin, fundId, group)
  if (closed.length > 0) {
    const latest = closed.map(p => p.period_end).sort().pop()!
    const next = new Date(`${latest}T00:00:00Z`)
    next.setUTCDate(next.getUTCDate() + 1)
    return next.toISOString().slice(0, 10)
  }

  const { postings } = await loadPostedLedger(admin, fundId, group)
  const dates = postings.map(p => p.entryDate).filter(Boolean).sort() as string[]
  return dates.length > 0 ? dates[0] : null
}

/**
 * Is the ledger ready to be closed for this span?
 *
 * The close allocates POSTED entries only. Anything still sitting as a draft inside
 * the window — an uncategorized bank transaction, an entry someone never posted —
 * has no P&L in the ledger yet, so it is allocated to nobody. Once the period locks,
 * it can't even be posted into that month without reopening. That silent stranding is
 * a blocker, not a warning.
 *
 * A bank balance that doesn't tie is a warning: it may be a timing difference you
 * knowingly accept, and it doesn't corrupt the allocation.
 */
export interface CloseReadiness {
  draftEntries: { count: number; earliest: string | null; items?: { id: string; entryDate: string; memo: string | null; amount: number }[] }
  unpostedBankTxns: { count: number; total: number }
  /**
   * Ledger cash (1000) against the imported bank feed, both as of the period end — the same
   * reconciliation the bank page runs, cut at the close date. Null only when no bank feed exists.
   */
  bank: { tiesOut: boolean; difference: number; ledgerCashBalance: number; bankEndingBalance: number; unmatchedCount: number } | null
  blockers: string[]
  /** Blocker text → the page that clears it (a quoted holding's page). Absent on older reviews. */
  blockerLinks?: Record<string, string>
  warnings: string[]
}

export interface CloseThroughPreview {
  start: string
  end: string
  /** One preview per calendar month in the span. */
  months: ClosePreview[]
  totalNetIncome: number
  basis: AllocationBasis
  /** See ClosePreview.mode. */
  mode: 'partners' | 'owner'
  readiness: CloseReadiness
  warnings: string[]
  suggestedEntries: CloseEntrySuggestion[]
}

async function persistCloseReview(
  admin: SupabaseClient, fundId: string, group: string, vehicleId: string, periodId: string,
  userId: string | null, readiness: CloseReadiness, periodEnd: string,
  bundle: { sha256: string; engineVersion: string; auditHead: { headSeq: number; headHash: string } | null } | { error: string },
): Promise<{ error?: string }> {
  const { accounts, postings } = await loadPostedLedger(admin, fundId, group, periodEnd)
  const tb = trialBalance(accounts, postings)
  // Is every dollar of P&L through the period end in a partner's capital account? Net income less
  // what the undistributed-earnings bridge says was allocated (the balance sheet's own figure).
  // An entity with no bridge (owner-mode books) closes its P&L another way: not applicable.
  // Books that keep retained earnings close nothing into capital: not applicable either.
  const retained = keepsRetainedEarnings(accounts)
  const hasBridge = accounts.some(a => a.subtype === 'undistributed_earnings')
  const unallocated = hasBridge && !retained ? balanceSheet(accounts, postings).partnersCapital.unallocatedEarnings : 0
  const allocationCheck = retained
    ? { status: 'not_applicable', detail: 'This entity keeps retained earnings: net income rolls into retained earnings at the year end rather than into capital.' }
    : !hasBridge
    ? { status: 'not_applicable', detail: 'This entity closes its results to owner equity rather than allocating them to partners.' }
    : Math.abs(unallocated) < 0.05
      ? { status: 'passed', detail: `All net income through ${periodEnd} is allocated to partners' capital.` }
      : { status: 'needs_review', detail: `${unallocated.toFixed(2)} of net income through ${periodEnd} is not in any partner's capital account.` }
  const checks = [
    { key: 'trial_balance', section: 'Ledger integrity', label: 'Trial balance', status: tb.balanced ? 'passed' : 'blocked', detail: tb.balanced ? 'Debits equal credits.' : 'The trial balance is out of balance.', evidence: tb },
    { key: 'draft_entries', section: 'Ledger integrity', label: 'No draft journal entries', status: readiness.draftEntries.count === 0 ? 'passed' : 'blocked', detail: readiness.draftEntries.count === 0 ? 'No drafts fall inside the period.' : `${readiness.draftEntries.count} draft entries remain.`, evidence: readiness.draftEntries },
    { key: 'bank_completeness', section: 'Cash reconciliation', label: 'Bank activity recorded', status: readiness.unpostedBankTxns.count === 0 ? 'passed' : 'blocked', detail: readiness.unpostedBankTxns.count === 0 ? 'No unmatched or unposted bank activity remains.' : `${readiness.unpostedBankTxns.count} bank transactions remain.`, evidence: readiness.unpostedBankTxns },
    { key: 'bank_reconciliation', section: 'Cash reconciliation', label: 'Bank reconciliation', status: readiness.bank == null ? 'not_applicable' : readiness.bank.tiesOut ? 'passed' : 'needs_review',
      detail: readiness.bank == null
        ? 'No bank transactions are imported for this entity, so there is nothing to reconcile.'
        : readiness.bank.tiesOut
          ? `Ledger cash equals the bank feed at the period end (${readiness.bank.ledgerCashBalance.toFixed(2)}).`
          : `Ledger cash ${readiness.bank.ledgerCashBalance.toFixed(2)} vs bank feed ${readiness.bank.bankEndingBalance.toFixed(2)} at the period end — difference ${readiness.bank.difference.toFixed(2)}${readiness.bank.unmatchedCount ? `, ${readiness.bank.unmatchedCount} unmatched transaction${readiness.bank.unmatchedCount === 1 ? '' : 's'}` : ''}.`,
      evidence: readiness.bank ?? {} },
    { key: 'allocation_completeness', section: 'Partner capital', label: 'Partner allocations complete', status: allocationCheck.status, detail: allocationCheck.detail, evidence: { unallocatedEarnings: unallocated } },
    { key: 'valuation_and_cutoff', section: 'Investments and cutoff', label: 'Valuation and cutoff review', status: readiness.warnings.length === 0 ? 'passed' : 'needs_review', detail: readiness.warnings.length === 0 ? 'No valuation or cutoff exceptions were reported.' : readiness.warnings.join(' '), evidence: { warnings: readiness.warnings } },
  ] as const
  // PREPARED, not approved: approval is a second person's act (lib/accounting/close-approval.ts).
  const { data: review, error } = await admin.from('close_reviews' as any).upsert({
    fund_id: fundId, vehicle_id: vehicleId, fiscal_period_id: periodId, status: 'prepared',
    prepared_by: userId, approved_by: null, approved_at: null, attestation: null,
    // The ledger snapshot is kept once, in the close's bundle (close_bundles.ledger_text). A copy
    // here and on the period too wrote the whole ledger three times a month, growing with
    // history, which is most of what a long re-close writes to disk. Without a bundle the review
    // keeps nothing and the period keeps the copy (see the lock below).
    trial_balance: tb, snapshot_text: null, updated_at: new Date().toISOString(),
  }, { onConflict: 'fiscal_period_id' }).select('id').single()
  if (error) return { error: error.message }
  const reviewId = (review as any).id
  await admin.from('close_review_checks' as any).delete().eq('close_review_id', reviewId)
  const { error: checksError } = await admin.from('close_review_checks' as any).insert(checks.map((check, index) => ({
    close_review_id: reviewId, check_key: check.key, section: check.section, label: check.label,
    status: check.status, detail: check.detail, evidence: check.evidence, sort_order: index,
  })))
  // The review row is replaced by a re-close; this record is not. Each close's outcome — every
  // check's result and the trial balance totals — stays in the audit trail as its own version.
  await recordAudit(admin, {
    fundId, vehicleId, actorId: userId, action: 'period.close', subjectType: 'fiscal_period', subjectId: periodId,
    details: {
      periodEnd, reviewId,
      checks: checks.map(c => ({ key: c.key, status: c.status, detail: c.detail })),
      trialBalance: { balanced: tb.balanced, totalDebits: tb.totalDebits, totalCredits: tb.totalCredits },
      // The reproducibility bundle this close produced (lib/accounting/close-bundle.ts): its hash
      // is the SHA-256 of its manifest, which pins the ledger, the terms, the engine's statements
      // and the audit trail's head before this event.
      closeBundle: 'error' in bundle ? { error: bundle.error } : bundle,
    },
  })
  return checksError ? { error: checksError.message } : {}
}

/**
 * The fund-of-funds inputs the pre-close check needs, or null when this fund holds no funds.
 *
 * Two figures per holding: what the position VALUES at (last manager NAV rolled forward for
 * our own cash flows since — see lib/portfolio/fof-metrics.ts) and what the LEDGER carries
 * for it (its 1100/1200 account pair). The check compares them; disagreement means a
 * period-end mark has not been booked.
 */
async function loadFofCloseInputs(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  asOf: string,
): Promise<{ positions: FundPosition[]; ledgerCarrying: Map<string, number>; pendingNotices: Set<string> } | null> {
  const [fof, ledger] = await Promise.all([
    loadFofData(admin, fundId, asOf, group),
    // loadPostedLedger already paginates (a vehicle can hold more than the PostgREST 1000-row
    // default, which would silently truncate) and already scopes to POSTED entries <= asOf.
    loadPostedLedger(admin, fundId, group, asOf),
  ])
  if (fof.positions.length === 0) return null

  return {
    positions: fof.positions,
    ledgerCarrying: ledgerCarryingByHolding(ledger.accounts, ledger.postings),
    pendingNotices: companiesWithPendingNotices(fof.positions, fof.events, asOf),
  }
}

/**
 * The quoted half of the close's inputs — positions priced by a feed rather than by a round.
 *
 * Returns null for a fund that has no feeds, so a purely private book runs exactly the query
 * count it ran before and none of this code path executes. Same shape as the FoF loader above,
 * for the same reason: the check itself is pure, and lives in lib/portfolio/quotes.ts.
 */
export async function loadQuoteCloseInputs(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  asOf: string,
): Promise<{
  positions: QuotedPosition[]
  feeds: PriceFeed[]
  observations: PriceObservation[]
  currency: string
} | null> {
  // THROWS on every failed read, like the FoF and wallet loaders: a failed feeds read is not "this
  // fund has no feeds", and the caller turns the throw into a blocker.
  const { data: feedRows, error: feedError } = await (admin as any)
    .from('price_feeds')
    .select('*')
    .eq('fund_id', fundId)
  if (feedError) throw new Error(`price feeds read failed: ${feedError.message}`)
  const feeds = ((feedRows as any[]) ?? []).map(f => ({
    id: f.id,
    companyId: f.company_id,
    kind: f.kind,
    symbol: f.symbol,
    exchange: f.exchange,
    quoteCurrency: f.quote_currency,
    quoteScale: Number(f.quote_scale ?? 1),
    activeFrom: f.active_from,
    activeUntil: f.active_until,
    restrictionUntil: f.restriction_until,
    restrictionDiscount: f.restriction_discount == null ? null : Number(f.restriction_discount),
  })) as PriceFeed[]
  if (feeds.length === 0) return null

  const [observations, { data: txnRows, error: txnError }, { data: companyRows, error: companyError }, ledger, currency] = await Promise.all([
    // Per feed, the one quote that prices the period end. A fund-wide read of every quote passes
    // the API's row cap within months and returns the OLDEST rows (lib/portfolio/quote-read.ts).
    latestQuotesAsOf(admin, fundId, feeds.map(f => f.id), asOf),
    (admin as any).from('investment_transactions').select('*').eq('fund_id', fundId),
    (admin as any).from('companies').select('*').eq('fund_id', fundId),
    loadPostedLedger(admin, fundId, group, asOf),
    fundCurrency(admin, fundId),
  ])
  if (txnError) throw new Error(`transactions read failed: ${txnError.message}`)
  if (companyError) throw new Error(`holdings read failed: ${companyError.message}`)

  // Transactions are cut at the period end BEFORE the roll-up sees them. Without this the
  // position would be valued on share counts — and splits — that had not happened yet, so a
  // re-close of an earlier period would not reproduce.
  const upTo = ((txnRows as any[]) ?? []).filter(t => !t.transaction_date || t.transaction_date <= asOf)
  // buildSoiPositions runs through computeSummary, so `shares` arrives SPLIT-ADJUSTED — which is
  // what a quote must be multiplied by (lib/splits.ts).
  const soi = buildSoiPositions(upTo, ((companyRows as any[]) ?? []) as SoiCompany[], group, new Date(asOf))
  const carrying = ledgerCarryingByHolding(ledger.accounts, ledger.postings)

  const positions: QuotedPosition[] = soi.map(p => ({
    companyId: p.companyId,
    name: p.name,
    shares: p.shares ?? 0,
    ledgerCarrying: carrying.get(p.companyId) ?? 0,
  }))

  return { positions, feeds, observations, currency }
}

/**
 * Watched wallets and what the chain says they hold.
 *
 * Returns null for a fund with no wallets, so a book holding no digital assets runs the query
 * count it ran before. Same posture as the FoF and quoted loaders above.
 *
 * @internal Exported for tests only.
 */
export async function loadWalletCloseInputs(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  asOf: string,
): Promise<{
  positions: { companyId: string; name: string; units: number }[]
  wallets: Wallet[]
  balances: WalletBalance[]
} | null> {
  const { data: walletRowsAll, error: walletError } = await (admin as any)
    // Wallets attached to one holding only: a wallet account (no holding) is reconciled per token
    // through its ledger (lib/crypto-wallets), not against a single holding's units.
    .from('crypto_wallets').select('*').eq('fund_id', fundId)
  if (walletError) throw new Error(`wallets read failed: ${walletError.message}`)
  const walletRows = ((walletRowsAll as any[]) ?? []).filter(w => w.company_id)
  if (walletRows.length === 0) return null

  const [{ data: txnRows, error: txnError }, { data: companyRows, error: companyError }] = await Promise.all([
    (admin as any).from('investment_transactions').select('*').eq('fund_id', fundId),
    (admin as any).from('companies').select('*').eq('fund_id', fundId),
  ])
  if (txnError) throw new Error(`transactions read failed: ${txnError.message}`)
  if (companyError) throw new Error(`holdings read failed: ${companyError.message}`)

  // Cut the history at the period end, then read the units through the same roll-up everything
  // else uses — so the quantity compared against the chain is SPLIT-ADJUSTED and matches what
  // the schedule of investments reports for the same date.
  const upTo = ((txnRows as any[]) ?? []).filter(t => !t.transaction_date || t.transaction_date <= asOf)

  // This entity's wallets only: one entity's close does not report another's chain balance, and
  // an untagged wallet speaks for a holding only when one entity held it by the period end — the
  // same rule, at the same date, as the schedule of investments (holding-entities.ts).
  const holders = holdersAsOf((txnRows as any[]) ?? [], asOf)
  const mine = walletsForEntity((walletRows as any[]) ?? [], group, holders)
  if (mine.length === 0) return null
  const wallets: Wallet[] = mine.map(walletFromRow)

  // Balances for these wallets only. A fund-wide read is silently truncated at PostgREST's
  // max_rows, and a missing balance reads as "not observed". Fail closed on an error.
  const { data: balRows, error: balError } = await (admin as any)
    .from('crypto_wallet_balances').select('*').in('wallet_id', wallets.map(w => w.id)).lte('as_of_date', asOf)
  if (balError) throw new Error(`wallet balances read failed: ${balError.message}`)
  const balances: WalletBalance[] = ((balRows as any[]) ?? []).map(balanceFromRow)

  const soi = buildSoiPositions(upTo, ((companyRows as any[]) ?? []) as SoiCompany[], group, new Date(asOf))
  const positions = soi.map(p => ({ companyId: p.companyId, name: p.name, units: p.shares ?? 0 }))

  return { positions, wallets, balances }
}

/**
 * Disposals whose recorded cost basis disagrees with the fund's own lot policy.
 *
 * Loaded per HOLDING rather than in one pass, because lots are consumed per holding and pooling
 * them across the portfolio would let a sale of one asset draw basis from another.
 *
 * Returns an empty list for a fund with no unit-bearing disposals, which is most funds — a
 * venture book exits whole positions and records the basis outright.
 */
async function loadLotIssues(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  asOf: string,
): Promise<string[]> {
  const [{ data: settings, error: settingsErr }, { data: txnRows, error: txnErr }, { data: companyRows, error: companyErr }] = await Promise.all([
    (admin as any).from('fund_settings').select('lot_method').eq('fund_id', fundId).maybeSingle(),
    (admin as any).from('investment_transactions').select('*').eq('fund_id', fundId),
    (admin as any).from('companies').select('id, name, holding_type').eq('fund_id', fundId),
  ])
  // A read that failed is not "no lot issues": checkReadiness turns it into a blocker, as it does
  // for every other check it could not run.
  const readErr = settingsErr ?? txnErr ?? companyErr
  if (readErr) throw new Error(readErr.message)
  const raw = (settings as any)?.lot_method
  const method: LotMethod = isLotMethod(raw) ? raw : 'fifo'

  const upTo = ((txnRows as any[]) ?? []).filter(t => !t.transaction_date || t.transaction_date <= asOf)
  const names = new Map(((companyRows as any[]) ?? []).map(c => [c.id as string, c.name as string]))

  const byCompany = new Map<string, any[]>()
  for (const t of upTo) {
    // Company-wide rows carry no vehicle; vehicle-tagged rows must match this one, or a sale in
    // one fund would consume lots bought by another.
    if (t.portfolio_group && t.portfolio_group !== group) continue
    if (!byCompany.has(t.company_id)) byCompany.set(t.company_id, [])
    byCompany.get(t.company_id)!.push(t)
  }

  const out: string[] = []
  for (const [companyId, txns] of Array.from(byCompany.entries())) {
    for (const issue of lotIssues(txns, method, names.get(companyId) ?? 'A holding')) {
      out.push(issue.message)
    }
  }
  return out
}

/**
 * The bank page's reconciliation (app/api/accounting/bank/reconcile), cut at the period end: ledger
 * cash on 1000 through `end` against every non-ignored bank transaction dated through `end`. Null
 * when the entity has no bank feed — there is then genuinely nothing to reconcile against.
 */
async function bankRecAsOf(
  admin: SupabaseClient, fundId: string, group: string, vehicleId: string | null, end: string,
): Promise<CloseReadiness['bank']> {
  const txnRows = await fetchAllRows((f, t) => admin.from('bank_transactions' as any)
    .select('txn_date, amount, status, journal_entry_id')
    .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
    .lte('txn_date', end).neq('status', 'ignored')
    .range(f, t))
  if ((txnRows as any[]).length === 0) return null
  const { accounts, postings, sourcedPostings } = await loadPostedLedger(admin, fundId, group, end)
  const cash = accounts.find(a => a.code === '1000')
  const ledgerCash = cash ? (accountBalances(postings).get(cash.id) ?? 0) : 0
  const transfers = cashTransferEntryIds(sourcedPostings, cash?.id)
  const rec = summarizeBankRec(
    (txnRows as any[]).map(t => ({ amount: Number(t.amount), matched: t.status === 'reconciled', cashTransfer: transfers.has(t.journal_entry_id) })), ledgerCash,
    openingCashBefore(postings, cash?.id, (txnRows as any[]).map(t => t.txn_date)),
  )
  return {
    tiesOut: rec.tiesOut, difference: rec.difference, ledgerCashBalance: rec.ledgerCashBalance,
    bankEndingBalance: rec.bankEndingBalance, unmatchedCount: rec.unmatchedCount,
  }
}

/** Pre-close checks over the whole span. */
/** @internal Exported for tests only. */
export async function checkReadiness(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  start: string,
  end: string
): Promise<CloseReadiness> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)

  // Every check below reads on its own, so they all read at once: one round of trips, not eight
  // one after another. Each keeps its own failure (a check that cannot run is a blocker), and the
  // blockers and warnings are still listed in the order the checks are written in.
  const settle = <T,>(p: Promise<T>): Promise<{ ok: T } | { failed: Error }> =>
    p.then(ok => ({ ok }), e => ({ failed: e instanceof Error ? e : new Error(String(e)) }))
  const strandedCheck: Promise<{ stranded: boolean; message: string | null }> = vehicleKindByName(admin, fundId, group).then(
    (kind): Promise<{ stranded: boolean; message: string | null }> | { stranded: boolean; message: string | null } =>
      closesToOwnerEquity(kind) ? { stranded: false, message: '' } : loadStrandedCapital(admin, fundId, group))
  const [[{ data: drafts }, { data: bankTxns }], stranded, fofRead, quotedRead, walletRead, lotIssues, bank, walletLedger] = await Promise.all([
    Promise.all([
      admin.from('journal_entries' as any)
        .select('id, entry_date, memo, journal_postings(amount)')
        .eq('book', ACTUAL_BOOK)
        .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
        .eq('status', 'draft')
        .gte('entry_date', start).lte('entry_date', end)
        .order('entry_date'),
      admin.from('bank_transactions' as any)
        .select('id, amount, status')
        .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
        .gte('txn_date', start).lte('txn_date', end)
        .in('status', ['unmatched', 'drafted']),
    ]),
    strandedCheck,
    settle(loadFofCloseInputs(admin, fundId, group, end)),
    settle(loadQuoteCloseInputs(admin, fundId, group, end)),
    settle(loadWalletCloseInputs(admin, fundId, group, end)),
    settle(loadLotIssues(admin, fundId, group, end)),
    bankRecAsOf(admin, fundId, group, vehicleId, end),
    settle(walletLedgerCloseWarnings(admin, fundId, group, start, end)),
  ])

  const draftRows = ((drafts as any[]) ?? [])
  const bankRows = ((bankTxns as any[]) ?? [])

  const blockers: string[] = []
  const warnings: string[] = []
  const blockerLinks: Record<string, string> = {}

  if (draftRows.length > 0) {
    const earliest = draftRows.map(d => d.entry_date).sort()[0]
    blockers.push(
      `${draftRows.length} journal entr${draftRows.length === 1 ? 'y is' : 'ies are'} still in draft inside this span (from ${earliest}). ` +
      `A draft has no P&L in the ledger, so closing would allocate nothing for it — and lock the period so it can't be posted. Post or void them first.`
    )
  }

  // Capital stranded on the pooled account means the allocation has nowhere to land for
  // those partners: the close would compute each partner's share from capital balances that
  // read 0, and lock the period on top of the result. Block, don't warn. Not a question an
  // owner's-equity vehicle can be asked — it has one equity account and no partners.
  if (stranded.stranded) {
    blockers.push(
      `LP capital is not attributed to partner accounts. ${stranded.message} ` +
      `Allocating on top of this would divide the period's income using capital balances that read zero. ` +
      `Attribute it on the entity's Capital accounts page first.`
    )
  }

  // Fund-of-funds positions. Skipped entirely for a fund holding no funds — FoF behaviour is
  // derived from the data, never a setting (lib/portfolio/fof.ts).
  // A register that could not be read is a blocker, not "holds no funds": closing on it would lock
  // a period whose fund marks nobody checked.
  const fof = 'ok' in fofRead ? fofRead.ok : null
  if ('failed' in fofRead) blockers.push(`The fund holdings could not be checked: ${fofRead.failed.message}. Try again before closing.`)
  if (fof) {
    const issues = fofCloseIssues(fof.positions, fof.ledgerCarrying, end, fof.pendingNotices)
    blockers.push(...issues.blockers)
    warnings.push(...issues.warnings)
  }

  // Quoted positions. Skipped entirely for a fund with no price feeds, so a private book is
  // unaffected — same posture as the FoF block above.
  // A quote check that could not run is a blocker, not "no feeds" — same rule as the FoF and wallet
  // blocks around it.
  const quoted = 'ok' in quotedRead ? quotedRead.ok : null
  if ('failed' in quotedRead) blockers.push(`The quoted positions could not be checked: ${quotedRead.failed.message}. Try again before closing.`)
  if (quoted) {
    const issues = quoteCloseIssues(
      quoted.positions, quoted.feeds, quoted.observations, end, quoted.currency, vehicleId,
    )
    blockers.push(...issues.blockers)
    warnings.push(...issues.warnings)
    Object.assign(blockerLinks, issues.links)
  }

  // Watched wallets. Warnings only, never blockers — see lib/portfolio/wallets.ts for why a
  // quantity disagreement is a decision the fund makes rather than a stop.
  // A wallet read that fails is a blocker, not "no wallets": closing on it would lock a period
  // whose chain balances nobody could see.
  const walletInputs = 'ok' in walletRead ? walletRead.ok : null
  if ('failed' in walletRead) blockers.push(`The watched wallets could not be read: ${walletRead.failed.message}. Try again before closing.`)
  if (walletInputs) {
    const issues = walletCloseIssues(
      walletInputs.positions, walletInputs.wallets, walletInputs.balances, end,
    )
    blockers.push(...issues.blockers)
    warnings.push(...issues.warnings)
  }

  // Wallet accounts' ledgers against the books (lib/crypto-wallets/close-check.ts). Warnings only:
  // an unposted movement or a unit difference is something to post, not a reason to stop.
  if ('ok' in walletLedger) warnings.push(...walletLedger.ok)

  // Cost basis on partial disposals. Warnings, not blockers: the recorded figure is what the
  // books use and a fund may have a deliberate reason for it, so this reports the disagreement
  // rather than overruling it. See lib/portfolio/lots.ts.
  if ('ok' in lotIssues) warnings.push(...lotIssues.ok)
  else blockers.push(`The cost-basis lots could not be checked: ${lotIssues.failed.message}. Try again before closing.`)

  if (bankRows.length > 0) {
    const total = roundCents(bankRows.reduce((s, t) => s + Number(t.amount), 0))
    blockers.push(
      `${bankRows.length} bank transaction${bankRows.length === 1 ? '' : 's'} in this span ${bankRows.length === 1 ? 'is' : 'are'} not posted yet (net ${total.toFixed(2)}). ` +
      `Categorize and post them on the Bank page — otherwise their income and expense is never allocated to any partner.`
    )
  }

  return {
    draftEntries: {
      count: draftRows.length,
      earliest: draftRows.map(d => d.entry_date).sort()[0] ?? null,
      // Listed so the close page can post them where the blocker is, not send you to the journal.
      items: draftRows.slice(0, 50).map(d => ({
        id: d.id, entryDate: d.entry_date, memo: d.memo ?? null,
        amount: ((d.journal_postings as any[]) ?? []).filter(p => Number(p.amount) > 0).reduce((s, p) => s + Number(p.amount), 0),
      })),
    },
    unpostedBankTxns: {
      count: bankRows.length,
      total: roundCents(bankRows.reduce((s, t) => s + Number(t.amount), 0)),
    },
    bank,
    blockers,
    warnings,
    blockerLinks,
  }
}

/** What closing through `endDate` would allocate, month by month. Writes nothing. */
/**
 * What a close through `endDate` would cover and whether it may run: the span (from the first
 * unclosed month), and the readiness blockers and scheduled-entry suggestions for it. Shared by
 * the preview and the close. The close needs only this, not a preview of every month: on a long
 * span the month previews alone outlast the request, before any month is closed.
 */
async function closeThroughPlan(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  endDate: string
): Promise<{ start: string; windows: { start: string; end: string; label: string }[]; readiness: CloseReadiness; suggestedEntries: Awaited<ReturnType<typeof loadCloseEntrySuggestions>> } | { error: string }> {
  const valid = validateCloseDate(endDate)
  if ('error' in valid) return valid

  const start = await nextCloseStart(admin, fundId, group)
  if (!start) return { error: 'Nothing to close — the ledger has no posted entries' }
  if (start > endDate) {
    // `start` is where the next close BEGINS. If a period is actually closed, say so;
    // otherwise the ledger simply has no POSTED entry before `start` — the message must
    // not claim a close that never happened (a vehicle can have years of DRAFT entries
    // before its first posted one). Post those drafts to bring them into scope.
    const closed = await closedPeriodRanges(admin, fundId, group)
    if (closed.length > 0) {
      const lastClosed = closed.map(p => p.period_end).sort().pop()!
      return { error: `Already closed through ${lastClosed} — pick a later date.` }
    }
    return { error: `Closing starts at ${start} (the first posted entry) — pick ${start} or later. Anything dated earlier is still a draft; post those entries first to include them.` }
  }

  const windows = monthWindows(start, endDate)

  // Belt to the date guard's braces. The start is DERIVED from the ledger, so a vehicle whose
  // first entry is mis-dated (1970, say) could still generate hundreds of windows from a
  // perfectly reasonable end date — each one a DB round-trip, an insert and a snapshot.
  if (windows.length > MAX_MONTHS_PER_CLOSE) {
    return {
      error:
        `That would close ${windows.length} months in one go, starting from ${start}. ` +
        `Close in smaller spans (at most ${MAX_MONTHS_PER_CLOSE} months at a time), or check whether ` +
        `an entry is mis-dated — the start date is derived from the earliest unclosed entry in the ledger.`,
    }
  }

  const readiness = await checkReadiness(admin, fundId, group, start, endDate)
  const suggestedEntries = await loadCloseEntrySuggestions(admin, fundId, group, start, endDate)
  const requiredSuggestions = suggestedEntries.filter(entry => entry.required)
  if (requiredSuggestions.length > 0) {
    readiness.blockers.push(
      `${requiredSuggestions.length} required scheduled entr${requiredSuggestions.length === 1 ? 'y is' : 'ies are'} missing. Create and review the draft${requiredSuggestions.length === 1 ? '' : 's'} before closing.`,
    )
  }
  const inferredSuggestions = suggestedEntries.filter(entry => entry.basis === 'recurring_pattern')
  if (inferredSuggestions.length > 0) {
    readiness.warnings.push(
      `${inferredSuggestions.length} recurring entr${inferredSuggestions.length === 1 ? 'y was' : 'ies were'} expected from prior-month patterns but not found in this period. Review the suggested draft${inferredSuggestions.length === 1 ? '' : 's'} or document why they do not recur.`,
    )
  }

  return { start, windows, readiness, suggestedEntries }
}

/** The furthest ahead a close may reach. A close is a period-END activity; closing into the
 *  distant future is never legitimate, and letting it happen is a denial-of-service. */
const MAX_MONTHS_PER_CLOSE = 120

export function validateCloseDate(endDate: string): { endDate: string } | { error: string } {
  if (!endDate) return { error: 'An end date is required' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return { error: 'The end date must be YYYY-MM-DD.' }
  }
  const parsed = new Date(`${endDate}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return { error: `"${endDate}" is not a real date.` }

  // A close reaches THROUGH a date, splitting the span into calendar months and locking each
  // one. An unbounded date is therefore a weapon: `endDate: "9999-12-31"` creates ~95,000
  // closed periods, and the period-lock trigger (20260714000004) then refuses every future
  // write to any date they cover. Undoing it means one reopen call per period, newest-first.
  //
  // Nothing legitimate closes into next year, let alone the next millennium.
  const horizon = new Date()
  horizon.setUTCMonth(horizon.getUTCMonth() + 1)
  if (parsed > horizon) {
    return { error: `Can't close through ${endDate} — it is in the future.` }
  }

  return { endDate }
}

export async function previewCloseThrough(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  endDate: string,
  opts: { /** @internal Off only to compare against uncached reads in tests. */ cache?: boolean } = {}
): Promise<CloseThroughPreview | { error: string }> {
  // Each month's preview reads the ledger; inside the cache only the first read is a full one.
  if (opts.cache === false) return previewCloseThroughUncached(admin, fundId, group, endDate)
  return withCloseCache(() => previewCloseThroughUncached(admin, fundId, group, endDate))
}

async function previewCloseThroughUncached(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  endDate: string
): Promise<CloseThroughPreview | { error: string }> {
  const plan = await closeThroughPlan(admin, fundId, group, endDate)
  if ('error' in plan) return plan
  const { start, windows, readiness, suggestedEntries } = plan

  const months: ClosePreview[] = []
  const warnings: string[] = []
  let shadowResiduals: Map<string, number> | undefined

  for (const w of windows) {
    const p = await previewClose(admin, fundId, group, w.start, w.end, shadowResiduals)
    if ('error' in p) return { error: `${w.label}: ${p.error}` }
    // The gap warning can't fire here — the start is derived, so there is no gap.
    months.push({ ...p, warnings: p.warnings.filter(x => !x.startsWith('There is unallocated P&L before')) })
    if (p.mode === 'partners') {
      if (!shadowResiduals) {
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        shadowResiduals = vehicleId
          ? await allocationResiduals(admin, fundId, vehicleId, w.start)
          : new Map<string, number>()
      }
      for (const category of p.categories) {
        for (const line of category.lines) {
          const key = `${category.sourceType}:${line.lpEntityId}`
          shadowResiduals.set(key, (shadowResiduals.get(key) ?? 0) + line.exactAmount - line.amount)
        }
      }
    }
  }

  const withActivity = months.filter(m => m.categories.length > 0)
  const allocatedAlready = months.reduce((n, m) => n + m.allocatedOnPosting.entries, 0)
  if (withActivity.length === 0 && allocatedAlready === 0) {
    warnings.push('No P&L activity in this span — closing will lock the books without allocating anything.')
  } else if (withActivity.length === 0) {
    // Not a warning: every entry was allocated to partners when it was posted.
    warnings.push(`All ${allocatedAlready} P&L entr${allocatedAlready === 1 ? 'y in this span was' : 'ies in this span were'} allocated to partners when posted — the close has nothing further to allocate and will review and lock the period.`)
  }
  const basis = months[0]?.basis ?? 'commitment'
  const mode = months[0]?.mode ?? 'partners'
  return {
    start,
    end: endDate,
    months,
    totalNetIncome: roundCents(months.reduce((s, m) => s + m.netIncome, 0)),
    basis,
    mode,
    readiness,
    suggestedEntries,
    warnings,
  }
}

/**
 * How long one close request may keep starting months. The MCP route and the Periods route both
 * run under a 300-second function limit, and the preview that opens a close already spends part of
 * it, so this leaves room for the month in flight to finish and the response to go out.
 */
export const CLOSE_TIME_BUDGET_MS = 240_000
/** Time kept back from a run's deadline for the run to record the close and go on. */
const CLOSE_DEADLINE_MARGIN_MS = 20_000

/**
 * The budget a close gets inside a request that has its own deadline (an approved run): what is
 * left of it, less a margin, and never more than the close's own budget. The first month always
 * starts, so a budget of zero still closes one month. @internal Exported for tests.
 */
export function closeBudgetWithin(deadline: number | undefined, now: number = Date.now()): number {
  if (deadline == null) return CLOSE_TIME_BUDGET_MS
  return Math.max(0, Math.min(CLOSE_TIME_BUDGET_MS, deadline - now - CLOSE_DEADLINE_MARGIN_MS))
}

/** Headroom kept beyond the slowest month so far before another month is started. */
const CLOSE_MONTH_MARGIN_MS = 15_000

/**
 * Whether another month fits in the budget: there must be room for the slowest month so far, with
 * a margin. The first month always starts. @internal Exported for tests.
 */
export function fitsAnotherMonth(elapsedMs: number, slowestMonthMs: number, budgetMs: number = CLOSE_TIME_BUDGET_MS): boolean {
  if (slowestMonthMs === 0) return true
  return elapsedMs + slowestMonthMs + CLOSE_MONTH_MARGIN_MS <= budgetMs
}

export interface CloseThroughResult {
  closed: { id: string; label: string; netIncome: number }[]
  /**
   * Set when the time budget ran out before every month was closed. The months closed so far
   * stand; closing through the same date again picks up at `from`, because the start is derived.
   */
  remaining?: { from: string; through: string; months: number; message: string }
}

/**
 * Close every month from the derived start through `endDate`, in order. Each month is
 * its own fiscal period with its own allocation entries, so a single month can be
 * reopened later without unwinding the rest.
 *
 * Stops at the first failure and leaves earlier months closed — they're valid on their
 * own, and re-running picks up where it left off (the start is derived).
 *
 * Each month snapshots the whole ledger and builds a bundle from it, so a month takes tens of
 * seconds on a large book and a year of them does not fit in one request. Rather than run into the
 * function's time limit (which kills the request mid-month and returns nothing to the caller), the
 * loop stops starting months once the next one would not fit, and says what is left.
 */
export async function closeThrough(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  endDate: string,
  opts: { budgetMs?: number; now?: () => number; /** @internal Off only to compare against uncached reads in tests. */ cache?: boolean } = {}
): Promise<CloseThroughResult | { error: string }> {
  // Every month after the first reads only what changed since the last close (close-cache.ts).
  if (opts.cache !== false) return withCloseCache(() => closeThroughUncached(admin, fundId, group, userId, endDate, opts))
  return closeThroughUncached(admin, fundId, group, userId, endDate, opts)
}

async function closeThroughUncached(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  endDate: string,
  opts: { budgetMs?: number; now?: () => number },
): Promise<CloseThroughResult | { error: string }> {
  const now = opts.now ?? Date.now
  const budgetMs = opts.budgetMs ?? CLOSE_TIME_BUDGET_MS
  const startedAt = now()

  // The span and readiness only: each month is previewed again as it closes
  // (closePeriodWithAllocation), so a preview of every month here would only spend the budget.
  const plan = await closeThroughPlan(admin, fundId, group, endDate)
  if ('error' in plan) return plan

  // Refuse rather than strand P&L. The preview shows these too, but the check is
  // enforced HERE so it can't be bypassed by calling the API directly.
  if (plan.readiness.blockers.length > 0) {
    return { error: `Not ready to close. ${plan.readiness.blockers.join(' ')}` }
  }

  return closeMonthsWithinBudget(
    plan.windows,
    endDate,
    w => closePeriodWithAllocation(admin, fundId, group, userId, w.start, w.end, w.label),
    { budgetMs, now, startedAt },
  )
}

/**
 * The month loop of closeThrough: close each window in order, stop at the first failure, and stop
 * starting months once the next one would not fit in the budget. @internal Exported for tests.
 */
export async function closeMonthsWithinBudget(
  windows: { start: string; end: string; label: string }[],
  through: string,
  closeMonth: (w: { start: string; end: string; label: string }) => Promise<{ id: string; netIncome: number } | { error: string }>,
  opts: { budgetMs: number; now: () => number; startedAt: number },
): Promise<CloseThroughResult | { error: string }> {
  const { budgetMs, now, startedAt } = opts
  const closed: { id: string; label: string; netIncome: number }[] = []
  let slowestMonthMs = 0

  for (let i = 0; i < windows.length; i++) {
    const w = windows[i]
    if (closed.length > 0 && !fitsAnotherMonth(now() - startedAt, slowestMonthMs, budgetMs)) {
      const left = windows.length - i
      return {
        closed,
        remaining: {
          from: w.start,
          through,
          months: left,
          message: `Closed ${closed.length} month${closed.length === 1 ? '' : 's'} (${closed[0].label} – ${closed[closed.length - 1].label}) before the time limit. ` +
            `${left} month${left === 1 ? ' is' : 's are'} still open, from ${w.label} — close through ${through} again to continue.`,
        },
      }
    }
    const monthStartedAt = now()
    const result = await closeMonth(w)
    if ('error' in result) {
      return closed.length > 0
        ? { error: `Closed ${closed.map(c => c.label).join(', ')}, then failed on ${w.label}: ${result.error}` }
        : { error: `${w.label}: ${result.error}` }
    }
    const monthMs = now() - monthStartedAt
    slowestMonthMs = Math.max(slowestMonthMs, monthMs)
    console.info(`[close] ${w.label} closed in ${Math.round(monthMs / 100) / 10}s (${Math.round((now() - startedAt) / 1000)}s into the request)`)
    closed.push({ id: result.id, label: w.label, netIncome: result.netIncome })
  }

  return { closed }
}

/**
 * The second readiness check, taken at snapshot time inside a close. Any blocker refuses the
 * close (the first pass, in closeThrough, already required none). @internal Exported for tests.
 */
export function snapshotRefusal(readiness: Pick<CloseReadiness, 'blockers'>): string | null {
  if (readiness.blockers.length === 0) return null
  return `Not ready to close, so nothing was locked. ${readiness.blockers.join(' ')}`
}

/**
 * Close a period: allocate its P&L to partners' capital, snapshot the ledger, and
 * lock the date range.
 *
 * Order matters. The fiscal period row is created OPEN, the allocation entries are
 * posted (persistEntry refuses to post into a closed period, so it must not be
 * locked yet), and only then is it marked closed. A failure part-way leaves an open
 * period with entries tagged to it, which reopening cleans up.
 */
export async function closePeriodWithAllocation(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  periodStart: string,
  periodEnd: string,
  label?: string
): Promise<{ id: string; entryIds: string[]; netIncome: number } | { error: string }> {
  // The closed-period list the request keeps for the lock check (periods.ts) goes stale whenever
  // a month is opened, locked or rolled back here: drop it before and after, whatever happens.
  forgetRows(admin, 'closed-periods|')
  // The open entries' lines are reused within one month of the close and no further (close-cache.ts).
  forgetTailPostings(admin)
  try {
    return await closeOnePeriod(admin, fundId, group, userId, periodStart, periodEnd, label)
  } finally {
    forgetRows(admin, 'closed-periods|')
    forgetTailPostings(admin)
  }
}

async function closeOnePeriod(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  periodStart: string,
  periodEnd: string,
  label?: string
): Promise<{ id: string; entryIds: string[]; netIncome: number } | { error: string }> {
  // Whether this exact range already has a period row is read alongside the preview (both only read).
  const existingRead = vehicleIdByName(admin, fundId, group).then(vid => admin
    .from('fiscal_periods' as any)
    .select('id')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vid)
    .eq('period_start', periodStart)
    .eq('period_end', periodEnd)
    .maybeSingle())
  existingRead.then(undefined, () => {})
  const preview = await previewClose(admin, fundId, group, periodStart, periodEnd)
  if ('error' in preview) return preview

  const vehicleId = await vehicleIdByName(admin, fundId, group)
  const codes = await accountIdByCode(admin, fundId, group)
  const bridgeId = codes.get(BRIDGE_CODE)
  if (!bridgeId) return { error: `The chart is missing account ${BRIDGE_CODE} Undistributed earnings — add it under the entity's Admin → Chart of accounts.` }

  const lpIds = Array.from(new Set(preview.categories.flatMap(c => c.lines.map(l => l.lpEntityId))))
  const capMap = await ensureCapitalAccounts(admin, fundId, group, lpIds)

  // 1. The period must exist and be OPEN so the allocation entries can post into it.
  //    Reuse an existing row for this exact range — reopening leaves the row behind as
  //    a record, and inserting blindly would pile up a duplicate on every re-close.
  const { data: existingPeriod } = await existingRead

  let periodId: string
  if (existingPeriod) {
    periodId = (existingPeriod as any).id
    await admin.from('fiscal_periods' as any)
      .update({ status: 'open', label: label ?? null, closed_at: null, closed_by: userId })
      .eq('id', periodId).eq('fund_id', fundId)
    forgetRows(admin, 'closed-periods|')

    // Void anything a PREVIOUS attempt at this period already posted, before we post a new
    // set. Without this, a close that died between posting its entries (step 2) and locking
    // the period (step 3) leaves the row 'open' with live `close:<periodId>` entries — and
    // re-running would post a SECOND full set against the same source_ref, silently doubling
    // every partner's allocation. Voiding first makes a re-close idempotent.
    const cleared = await voidCloseEntries(admin, fundId, vehicleId, periodId)
    if ('error' in cleared) return { error: `Couldn't clear the previous close attempt: ${cleared.error}` }
  } else {
    const { data: periodRow, error: periodErr } = await admin
      .from('fiscal_periods' as any)
      .insert({
        fund_id: fundId,
        portfolio_group: group,
        vehicle_id: vehicleId,
        period_start: periodStart,
        period_end: periodEnd,
        label: label ?? null,
        status: 'open',
        closed_by: userId,
      })
      .select('id')
      .single()
    if (periodErr) return { error: periodErr.message }
    periodId = (periodRow as any).id
  }
  const sourceRef = `close:${periodId}`
  const entryIds: string[] = []

  // 2 (owner mode). One entry per category, net income to the single equity account — a
  // management company's members' capital or an individual's owner's capital. No partner
  // lines, no carry, no associate economics: none of those exist for these kinds.
  // Books that keep retained earnings post nothing here (see ClosePreview.retainedEarnings).
  if (preview.mode === 'owner' && !preview.retainedEarnings) {
    const { data: ownerAcct } = await admin
      .from('chart_of_accounts' as any)
      .select('id')
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
      .eq('subtype', 'members_capital')
      .maybeSingle()
    if (!ownerAcct) {
      await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
      return { error: "The chart has no owner's capital account (subtype members_capital) — add it under the entity's Admin → Chart of accounts." }
    }
    const kind = await vehicleKindByName(admin, fundId, group)
    const entries = ownerCloseEntries(preview.categories, {
      fundId, bridgeId, ownerCapitalId: (ownerAcct as any).id, periodStart, periodEnd, sourceRef, label, ownerNoun: ownerNoun(kind),
    })
    // Posted together: three writes for the month, not three or four per entry, or none when a
    // re-close finds the same entries its reopen voided (reviveVoidedEntries).
    const result = await reviveVoidedEntries(admin, fundId, group, sourceRef, entries)
      ?? await persistEntriesTogether(admin, fundId, group, userId, entries)
    if ('error' in result) {
      await reopenPeriodWithReversal(admin, fundId, group, periodId)
      await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
      const which = result.entryIndex != null ? entries[result.entryIndex]?.memo : null
      return { error: `Close failed${which ? ` (${which})` : ''}: ${result.error}` }
    }
    entryIds.push(...result.entryIds)
  }

  // 2. Post one allocation entry per category, tagged so reopening can find them.
  const allocationEntries: { entry: JournalEntry; label: string }[] = []
  for (const cat of preview.mode === 'owner' ? [] : preview.categories) {
    const postings: Posting[] = [
      // The bridge takes the whole category; each partner takes their share.
      { accountId: bridgeId, amount: roundCents(cat.capitalEffect), currency: 'USD', lpEntityId: null },
    ]
    for (const line of cat.lines) {
      if (line.amount === 0) continue
      const accountId = capMap.get(line.lpEntityId)
      if (!accountId) return { error: `No capital account for partner ${line.name}` }
      // Credit capital when the category increases it — hence the negation.
      postings.push({ accountId, amount: roundCents(-line.amount), currency: 'USD', lpEntityId: line.lpEntityId })
    }

    const entry: JournalEntry = {
      fundId,
      entryDate: periodEnd,
      memo: `${label ?? `${periodStart} → ${periodEnd}`} close — ${cat.label} allocated to partners`,
      sourceType: cat.sourceType,
      sourceRef,
      postings,
    }
    allocationEntries.push({ entry, label: cat.label })
  }
  // Every category's entry is built before any is written (a missing capital account refuses
  // the month with nothing posted), then they post together: three writes, not three or four each.
  {
    // A re-close of a month whose allocation has not changed puts back the entries its reopen voided
    // (reviveVoidedEntries) instead of writing the same lines again.
    const built = allocationEntries.map(a => a.entry)
    const result = await reviveVoidedEntries(admin, fundId, group, sourceRef, built)
      ?? await persistEntriesTogether(admin, fundId, group, userId, built)
    if ('error' in result) {
      // Roll back: void anything already posted and drop the period.
      await reopenPeriodWithReversal(admin, fundId, group, periodId)
      await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
      const which = result.entryIndex != null ? allocationEntries[result.entryIndex]?.label : null
      return { error: `Allocation failed${which ? ` (${which})` : ''}: ${result.error}` }
    }
    entryIds.push(...result.entryIds)
  }

  // 2b. ACCRUE NOTE INTEREST — before carry, because it is income, and carry is computed on the
  // NAV that income produces. A note earns its coupon whether or not anyone books it; not
  // accruing understates the fund's income and the position's carrying value, and then at
  // conversion the interest appears inside the equity's cost basis with no record of where it
  // came from.
  const interestResult = await accrueNoteInterest(admin, fundId, group, userId, periodEnd, sourceRef)
  if ('error' in interestResult) {
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
    return { error: `Note interest accrual failed: ${interestResult.error}` }
  }
  entryIds.push(...interestResult.entryIds)

  // 2c. ACCRUE CARRIED INTEREST — last, and only after every other category has landed.
  //
  // Carry is computed on the NAV those allocations produce, so it cannot be just another
  // category in the loop above: it depends on their result. Ask "if the fund liquidated at
  // today's NAV, what would the GP be owed?", compare that to what is already accrued, and post
  // the difference. Because the TARGET is recomputed from scratch every period, a fall in NAV
  // reverses the accrual on its own — there is no clawback special case.
  //
  // Without this, every LP's NAV overstates what they would actually receive by the GP's share
  // of the unrealized gain.
  const carryResult = preview.mode === 'owner'
    ? { entryId: undefined as string | undefined }
    : await accrueCarry(admin, fundId, group, userId, periodEnd, sourceRef)
  if ('error' in carryResult) {
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
    return { error: `Carry accrual failed: ${carryResult.error}` }
  }
  if (carryResult.entryId) entryIds.push(carryResult.entryId)

  // 2c'. THE GP CLAWBACK, once this close reaches the fund's end (lib/accounting/carry-clawback.ts):
  // carry paid beyond the entitlement the accrual just trued up to, booked as owed back.
  if (preview.mode !== 'owner') {
    const clawback = await bookClawbackAtFundEnd(admin, fundId, group, userId, periodEnd, sourceRef, await loadCarryTerms(admin, fundId, group))
    if ('error' in clawback) {
      await reopenPeriodWithReversal(admin, fundId, group, periodId)
      await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
      return { error: `GP clawback failed: ${clawback.error}` }
    }
    if (clawback.entryId) entryIds.push(clawback.entryId)
  }

  // 2d. ACCRUE FUND ECONOMICS EARNED — only if THIS vehicle is the GP/associate of another fund.
  // Marks its Investment in Fund (1500) to its fund-book position on its own books: BOTH the carry
  // it earned (carry points) AND the appreciation of its own GP capital commitment (ownership),
  // each line filed into its matching capital-account bucket and allocated to members. Self-
  // contained: uses this close's own source_ref, reconciles to the served-fund target per line, and
  // reverses with the ordinary vehicle-scoped reopen. A no-op for a normal fund vehicle.
  const earnedResult = preview.mode === 'owner'
    ? { entryIds: [] as string[] }
    : await accrueAssociateEconomics(admin, fundId, group, userId, periodEnd, sourceRef)
  if ('error' in earnedResult) {
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
    return { error: `Associate economics accrual failed: ${earnedResult.error}` }
  }
  entryIds.push(...earnedResult.entryIds)

  // Preserve the exact pro-rata entitlement behind the cent-denominated journal lines. Only
  // CLOSED periods feed the next preview, so reopening automatically removes this period from
  // cumulative rounding without deleting its audit trail.
  if (preview.mode === 'partners') {
    const roundingRows = preview.categories.flatMap(category => category.lines.map(line => ({
      fund_id: fundId,
      vehicle_id: vehicleId,
      fiscal_period_id: periodId,
      source_type: category.sourceType,
      lp_entity_id: line.lpEntityId,
      exact_amount: line.exactAmount,
      posted_amount: line.amount,
    })))
    if (roundingRows.length > 0) {
      const { error: roundingErr } = await admin.from('close_allocation_rounding' as any)
        .upsert(roundingRows, { onConflict: 'fiscal_period_id,source_type,lp_entity_id' })
      if (roundingErr) {
        await reopenPeriodWithReversal(admin, fundId, group, periodId)
        await admin.from('fiscal_periods' as any).delete().eq('id', periodId).eq('fund_id', fundId)
        return { error: `Could not preserve cumulative allocation rounding: ${roundingErr.message}` }
      }
    }
  }

  // 3. Snapshot and lock. The snapshot, the readiness checks and the bundle built from the
  // snapshot only read, and nothing writes between them, so they run side by side. Their outcomes
  // are still weighed in the order they always were: the snapshot, then the checks, then the bundle.
  const snapshotRead = exportLedgerText(admin, fundId, group, periodEnd)
  const bundleRead = snapshotRead.then(snap => prepareCloseBundle(admin, {
    fundId, group, vehicleId: vehicleId!, fiscalPeriodId: periodId, periodStart, periodEnd, snapshot: snap,
  }))
  bundleRead.catch(() => {}) // weighed below; never an unhandled rejection when an earlier step returns
  const [snapshotResult, readinessResult] = await Promise.all([
    snapshotRead.then(ok => ({ ok }), (e: unknown) => ({ failed: e })),
    checkReadiness(admin, fundId, group, periodStart, periodEnd).then(ok => ({ ok }), (e: unknown) => ({ failed: e })),
  ])
  if ('failed' in snapshotResult) {
    const e = snapshotResult.failed
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    return { error: `The ledger snapshot could not be taken, so the period was not closed: ${e instanceof Error ? e.message : String(e)}` }
  }
  const snapshot = snapshotResult.ok
  if ('failed' in readinessResult) throw readinessResult.failed
  const readiness = readinessResult.ok
  // closeThrough refused on any blocker before this month was touched, so a blocker now is new — a
  // read that failed this time, or this month's own check finding what the span's did not. Fail
  // closed: undo this month's entries rather than lock a period whose review says "blocked".
  const refusal = snapshotRefusal(readiness)
  if (refusal) {
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    return { error: refusal }
  }
  // The reproducibility bundle: built from the snapshot this close locks, so its hash can go
  // into the period.close audit event. Best-effort — a bundle that cannot be built is recorded as
  // such and never refuses the close (lib/accounting/close-bundle.ts).
  const bundleInput = { fundId, group, vehicleId: vehicleId!, fiscalPeriodId: periodId, periodStart, periodEnd, snapshot }
  let bundle: CloseBundle | null = null
  let bundleError: string | null = null
  try {
    bundle = await bundleRead
  } catch (e) {
    bundleError = `The reproducibility bundle could not be built: ${e instanceof Error ? e.message : String(e)}`
    console.error('[close] bundle', bundleError)
  }
  const review = await persistCloseReview(admin, fundId, group, vehicleId!, periodId, userId, readiness, periodEnd,
    bundle
      ? { sha256: bundle.sha256, engineVersion: bundle.manifest.engine.version, auditHead: bundle.manifest.auditChain }
      : { error: bundleError ?? 'not built' })
  if (review.error) {
    await reopenPeriodWithReversal(admin, fundId, group, periodId)
    return { error: `Could not preserve the close review record: ${review.error}` }
  }
  // The period keeps its own copy of the snapshot only when there is no bundle to hold it.
  const lock = { status: 'closed', closed_at: new Date().toISOString(), closed_by: userId, snapshot_text: bundle ? null : snapshot }
  const lockPeriod = (values: Record<string, unknown>) => admin
    .from('fiscal_periods' as any)
    .update(values)
    .eq('id', periodId)
    .eq('fund_id', fundId)
  let { error: closeErr } = await lockPeriod({ ...lock, close_bundle_sha256: bundle?.sha256 ?? null })
  // Released before the migration adding close_bundle_sha256 is pushed: lock without it.
  if (isMissingSchema(closeErr)) ({ error: closeErr } = await lockPeriod(lock))
  if (closeErr) {
    await admin.from('close_reviews' as any).update({ status: 'reopened', updated_at: new Date().toISOString() })
      .eq('fiscal_period_id', periodId).eq('fund_id', fundId)
    return { error: closeErr.message }
  }

  // Kept after the lock, so a bundle exists only for a close that happened. A failure here leaves
  // the close standing; the audit event still carries the hash.
  if (bundle) {
    try {
      const stored = await storeCloseBundle(admin, bundleInput, bundle, userId)
      if ('error' in stored) {
        console.error('[close] bundle not stored', stored.error)
        await keepSnapshotOnPeriod(admin, fundId, periodId, snapshot)
      }
    } catch (e) {
      console.error('[close] bundle not stored', e)
      await keepSnapshotOnPeriod(admin, fundId, periodId, snapshot)
    }
  }

  await removeSupersededPeriods(admin, fundId, vehicleId, periodId, periodStart, periodEnd)

  return { id: periodId, entryIds, netIncome: preview.netIncome }
}

/** A bundle that could not be kept leaves the snapshot on the period instead, so one copy survives. */
async function keepSnapshotOnPeriod(admin: SupabaseClient, fundId: string, periodId: string, snapshot: string): Promise<void> {
  const { error } = await admin.from('fiscal_periods' as any).update({ snapshot_text: snapshot }).eq('id', periodId).eq('fund_id', fundId)
  if (error) console.error('[close] snapshot not kept on the period', error.message)
}

/**
 * Delete period rows this close has SUPERSEDED — leftovers that overlap the range just closed
 * but hold nothing.
 *
 * Row reuse above matches on the EXACT range, which is right: two genuinely different windows
 * are two different periods. But it means a pre-existing row with a non-standard range (a
 * December ending on the 30th, say) is orphaned rather than replaced when the calendar-month
 * close runs — leaving an OPEN period overlapping a CLOSED one, both labelled the same month.
 * That reads as a second, unfinished close of a month that is in fact closed.
 *
 * Deliberately narrow, because a fiscal period is a record and deleting one is not reversible.
 * A row is removed only when ALL of these hold:
 *   - it overlaps the range just closed, and is not the row we closed;
 *   - it is NOT closed itself (a closed period is real history — overlapping ones need a human);
 *   - no journal entry points at it, and it has no `close:<id>` entries of its own.
 * Anything failing those is left exactly where it is.
 */
async function removeSupersededPeriods(
  admin: SupabaseClient,
  fundId: string,
  vehicleId: string | null,
  keepId: string,
  periodStart: string,
  periodEnd: string
): Promise<void> {
  const { data: overlapping } = await admin
    .from('fiscal_periods' as any)
    .select('id, status')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .neq('id', keepId)
    .lte('period_start', periodEnd)
    .gte('period_end', periodStart)

  for (const p of ((overlapping as any[]) ?? [])) {
    if (p.status === 'closed') continue

    const [{ count: entryCount }, { count: closeCount }] = await Promise.all([
      admin.from('journal_entries' as any).select('id', { count: 'exact', head: true }).eq('book', ACTUAL_BOOK)
        .eq('fund_id', fundId).eq('period_id', p.id),
      admin.from('journal_entries' as any).select('id', { count: 'exact', head: true }).eq('book', ACTUAL_BOOK)
        .eq('fund_id', fundId).eq('source_ref', `close:${p.id}`),
    ])
    if ((entryCount ?? 0) > 0 || (closeCount ?? 0) > 0) continue

    await admin.from('fiscal_periods' as any).delete().eq('id', p.id).eq('fund_id', fundId)
  }
}

/**
 * Accrue interest earned on convertible notes, as at `periodEnd`.
 *
 *   Dr 1150-<company>  Accrued interest   (asset, per company)
 *   Cr 4110            Note interest income
 *
 * Kept apart from 4100 (bank interest) on purpose: an LP reading the income statement should be
 * able to tell yield the PORTFOLIO produced from yield the BANK ACCOUNT produced. Both roll into
 * `operatingIncome` on a capital account, but they are different lines, because they are
 * different businesses.
 *
 * Preferred dividends are NOT accrued here. A cumulative dividend accrues to the liquidation
 * preference, not to income — it is not earned until declared, and its effect reaches the
 * statements through the fair-value mark. `loadNotes` reads `interest_rate` and never
 * `dividend_rate`.
 *
 * Self-correcting: the target is recomputed from the note terms every close, so fixing a wrong
 * rate repairs the balance at the next close rather than compounding.
 */
async function accrueNoteInterest(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  periodEnd: string,
  sourceRef: string
): Promise<{ entryIds: string[] } | { error: string }> {
  let notes: Awaited<ReturnType<typeof loadNotes>>
  try {
    notes = await loadNotes(admin, fundId, group, periodEnd)
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
  if (notes.length === 0) return { entryIds: [] }

  const codes = await accountIdByCode(admin, fundId, group)
  const incomeId = codes.get(NOTE_INTEREST_INCOME)
  if (!incomeId) {
    // The chart predates note support. Say so rather than silently skipping the accrual —
    // a fund holding notes that books no interest is understating its income every period.
    return { error: `${group} is missing account ${NOTE_INTEREST_INCOME} (Note interest income). Re-sync the chart of accounts.` }
  }

  const companies = Array.from(
    new Map(notes.map(n => [n.companyId, { id: n.companyId, name: n.companyName }])).values()
  )
  const accts = await ensureInvestmentAccounts(admin, fundId, group, companies)

  // What's already accrued, per company, straight from the ledger.
  const { postings } = await loadPostedLedger(admin, fundId, group, periodEnd)
  const balances = accountBalances(postings)
  const accruedByCompany = new Map<string, number>()
  for (const c of companies) {
    const id = accts.get(c.id)?.accruedInterestId
    if (id) accruedByCompany.set(c.id, roundCents(balances.get(id) ?? 0))
  }

  const accruals = noteAccruals(notes, accruedByCompany, periodEnd)
  const entryIds: string[] = []

  for (const a of accruals) {
    const accruedId = accts.get(a.companyId)?.accruedInterestId
    if (!accruedId) continue

    const entry: JournalEntry = {
      fundId,
      entryDate: periodEnd,
      sourceType: 'income',
      memo: a.delta > 0
        ? `Note interest accrued — ${a.companyName}`
        : `Note interest accrual adjusted — ${a.companyName}`,
      sourceRef, // reopening the period voids this with everything else the close posted
      postings: [
        { accountId: accruedId, amount: a.delta, currency: 'USD', lpEntityId: null },
        { accountId: incomeId, amount: roundCents(-a.delta), currency: 'USD', lpEntityId: null },
      ],
    }
    const result = await persistEntry(admin, fundId, group, userId, entry, 'posted')
    if ('error' in result) return { error: `${a.companyName}: ${result.error}` }
    entryIds.push(result.entryId)
  }

  return { entryIds }
}

/**
 * Post this period's carried-interest accrual, if the vehicle has carry terms.
 *
 * Everything it needs comes from the ledger as at `periodEnd`:
 *   - each LP's contributions, distributions and current capital (the roll-forward buckets)
 *   - how much carry is ALREADY accrued (what earlier accruals charged the LPs' `carriedInterest`)
 *   - dated contributions, for the preferred-return hurdle
 *
 * The GP partner is excluded from the LP economics — it is receiving the carry, not paying it.
 */
async function accrueCarry(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  periodEnd: string,
  sourceRef: string
): Promise<{ entryId?: string } | { error: string }> {
  const terms = await loadCarryTerms(admin, fundId, group)
  if (terms.kind === 'none' || terms.carryRate <= 0) return {}
  if (terms.recipients.length === 0) {
    return { error: `${group} has carry terms but no recipient set to receive the carry.` }
  }
  const recipientIds = new Set(terms.recipients.map(r => r.lpEntityId))

  // The books as they now stand, INCLUDING the allocation entries we just posted.
  const { capitalPostings } = await loadPostedLedger(admin, fundId, group, periodEnd)

  // Carry already charged to the LPs — the accrual trues each LP up to its share of the target.
  // NOTE: only the per-period DELTA is split by the current recipients/pcts. Changing the split (or
  // removing a recipient) is PROSPECTIVE — it does not rebalance carry already accrued in prior
  // periods. LP-side totals stay correct regardless; treat the recipient split as stable once carry
  // has begun accruing.
  //
  // The recipients receive carry; they don't pay it, so they are outside `lps` and their own
  // contributions are outside the hurdle (carryAccrualInputs, in the fund engine). Unless the GP
  // commit bears carry: then they are in both, and each recipient's line nets what it bears against
  // what it receives, so the entry's lines already balance.
  //
  // A waterfall per LP (waterfallScope 'per_lp') charges each LP the GP's take from its own
  // waterfall, on its share of the liquidation by contributions, its own capital, hurdle and what it
  // actually received (carryTargetByLp).
  const perLp = runsPerLp(terms)
  const { lps, contributions, alreadyAccrued, distributions, bearing, lpContributions } = carryAccrualInputs(capitalPostings, terms.recipients, periodEnd, terms.gpCommitBearsCarry, { perLp })

  if (lps.length === 0) return {}

  const accrual = carryAccrual({ lps, contributions, distributions, asOf: periodEnd, ...(lpContributions ? { lpContributions } : {}) }, terms, alreadyAccrued, bearing)
  if (accrual.perLp.size === 0) return {}

  const capMap = await ensureCapitalAccounts(admin, fundId, group, [
    ...Array.from(accrual.perLp.keys()),
    ...Array.from(recipientIds),
  ])
  const codes = await accountIdByCode(admin, fundId, group)
  const gpCapitalId = codes.get('3000') ?? ''

  const entry = buildCarryEntry(
    {
      fundId,
      entryDate: periodEnd,
      memo:
        (accrual.delta > 0
          ? `Carried interest accrued at ${periodEnd} NAV`
          : accrual.delta < 0
            ? `Carried interest accrual reversed — NAV fell at ${periodEnd}`
            : `Carried interest trued up across partners at ${periodEnd}`)
        + (perLp ? ' (waterfall run per LP: each LP charged its own carry)' : ''),
    },
    accrual.perLp,
    capMap,
    gpCapitalId,
    undefined,
    bearing ? 'netted' : terms.recipients,
  )
  entry.sourceRef = sourceRef // so reopening the period voids the accrual with everything else

  const result = await persistEntry(admin, fundId, group, userId, entry, 'posted')
  if ('error' in result) return { error: result.error }
  return { entryId: result.entryId }
}

/**
 * The fund-performance lines an associate marks onto its OWN books, each with the source_type that
 * files it into the matching roll-forward bucket. Carried interest follows carry points; every
 * other line follows ownership — the `lookThroughAccount` split handles both. Deliberately EXCLUDES
 * contributions, distributions, transfers and the opening balance: those are cash/capital already
 * on the associate's books (the GP commit is funded, distributions are received), not performance
 * to mark.
 */
export const ASSOCIATE_MARKUP_LINES: { bucket: keyof CapitalAccount; sourceType: string; label: string }[] = [
  { bucket: 'operatingIncome', sourceType: 'income', label: 'Operating income' },
  { bucket: 'realizedGains', sourceType: 'realized_gain', label: 'Realized gain / (loss)' },
  { bucket: 'unrealizedGains', sourceType: 'valuation', label: 'Unrealized gain / (loss)' },
  { bucket: 'managementFees', sourceType: 'management_fee', label: 'Management fees' },
  { bucket: 'expenses', sourceType: 'partnership_expense', label: 'Partnership expenses' },
  { bucket: 'fxTranslation', sourceType: 'fx_revaluation', label: 'FX translation' },
  { bucket: 'carriedInterest', sourceType: 'carried_interest', label: 'Carried interest' },
  // The catch-all. A capital posting whose source type the roll-forward doesn't name (a `manual`
  // reallocation between partners, say) lands in `unclassified`, and so does the look-through's
  // rounding drift. Leaving it out meant the associate's stake silently missed its target by that
  // amount. Booked as `manual`, which buckets back to `unclassified`, so the next close sees it as
  // already booked (markupPostings) instead of booking it again.
  { bucket: 'unclassified', sourceType: 'manual', label: 'Other capital adjustments' },
]

/**
 * The roll-forward lines the markup leaves alone on purpose: cash and capital already on the
 * associate's own books (see above). Every other activity line must be in ASSOCIATE_MARKUP_LINES,
 * so a new line can't drop out of the markup unnoticed. @internal Exported for tests.
 */
export const ASSOCIATE_MARKUP_EXCLUDED: (keyof CapitalAccount)[] = ['contributions', 'distributions', 'transfers']

/**
 * Book, on a GP/associate entity's OWN books, its EQUITY-METHOD share of the fund it is the GP of —
 * the appreciation of its own GP capital commitment (ownership) AND the carried interest it earned
 * (carry points), each allocated to members. Kept SPLIT on the asset side so Investment in Fund
 * (1500) stays at cost: the appreciation marks up 1550 (unrealized gain on the stake), the carry
 * marks up 1600 (carry receivable). A GP entity's committed capital is invested in the fund and
 * moves with it, so both pieces belong on its books.
 *
 * Runs during the ASSOCIATE'S OWN close (not the served fund's), so it is fully self-contained: it
 * carries this close's own `source_ref`, and the ordinary vehicle-scoped reopen/re-close reverses
 * and replaces it — no cross-vehicle reversal.
 *
 * RECONCILES TO A TARGET per line, it does not mirror a delta. The target is the associate's
 * fund-book position at `periodEnd`, split among members by the SAME `lookThroughAccount` the
 * reports use. Each posting is `target − already-booked` for that bucket — so a missed prior close
 * self-corrects and a fall in NAV reverses on its own. Contributions/distributions are left alone
 * (booked as cash). No-op unless this vehicle is a linked, ledger GP/associate with a 1500 account.
 *
 * NOTE: reads the served fund's CURRENT marks, so close the served fund first; if the associate is
 * closed before the fund accrues, re-closing the associate reconciles it.
 */
async function accrueAssociateEconomics(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  periodEnd: string,
  sourceRef: string,
): Promise<{ entryIds: string[] } | { error: string }> {
  // Every vehicle this associate serves (a fund and any SPVs it is also GP of): its position is
  // the sum of its capital accounts across all of them.
  const links = await gpLinksFor(admin, fundId, group)
  const link = links[0]
  if (!link) return { entryIds: [] }
  const codes = await accountIdByCode(admin, fundId, group)
  const investmentId = codes.get('1500')
  if (!investmentId) return { entryIds: [] }
  // Split the markup so Investment in Fund (1500) stays at COST: the appreciation lands in 1550
  // (unrealized gain on the stake), carry in 1600 (carry receivable). Fall back to 1500 if a chart
  // wasn't reseeded with the split accounts, so an older associate still closes (just lumped).
  const unrealizedInFundId = codes.get('1550') ?? investmentId
  const carryReceivableId = codes.get('1600') ?? investmentId

  const [associateAccount, own, ownership, terms] = await Promise.all([
    associatePosition(admin, fundId, links, periodEnd),
    loadCapitalPostings(admin, fundId, group, periodEnd),
    loadOwnershipBasis(admin, fundId, link, periodEnd),
    loadPartnerTerms(admin, fundId, group),
  ])

  // Target: the associate's fund-book position, split among members (capital by ownership, carry
  // by points). Booked: what its own books already carry for each line.
  const carryWeights = new Map<string, number>(
    terms
      .filter((t: any) => t.category === 'carried_interest' && t.participates && t.weightOverride != null)
      .map((t: any) => [t.lpEntityId as string, Number(t.weightOverride)] as [string, number])
  )
  const members = associateMembers(ownership.weights, carryWeights)
  if (members.length === 0) return { entryIds: [] }
  const split = lookThroughAccount(associateAccount, members)
  // Already booked = what earlier markups posted, not the associate's whole capital account: its
  // OWN income and expenses (bank interest, legal fees) fall in the same buckets, and counting them
  // would make the markup reverse them.
  const markupIds = await entriesTouching(admin, fundId, group, [unrealizedInFundId, carryReceivableId])
  const ownAccounts = computeCapitalAccounts(markupPostings(own.postings, markupIds))

  // Carry PAID nets against the own-book carriedInterest bucket, so add it back to recover the
  // amount already accrued (only the carry line has a paid-out counterpart).
  const carryPaidByLp = new Map<string, number>()
  for (const p of own.postings) {
    if (p.lpEntityId && p.sourceType === 'carry_distribution') {
      carryPaidByLp.set(p.lpEntityId, roundCents((carryPaidByLp.get(p.lpEntityId) ?? 0) + p.amount))
    }
  }

  const capMap = await ensureCapitalAccounts(admin, fundId, group, members.map(m => m.lpEntityId))
  const entryIds: string[] = []

  for (const line of ASSOCIATE_MARKUP_LINES) {
    const perMember = new Map<string, number>()
    for (const m of members) {
      const target = roundCents(split.get(m.lpEntityId)?.[line.bucket] ?? 0)
      const paidBack = line.bucket === 'carriedInterest' ? (carryPaidByLp.get(m.lpEntityId) ?? 0) : 0
      const booked = roundCents((ownAccounts.get(m.lpEntityId)?.[line.bucket] ?? 0) + paidBack)
      const delta = roundCents(target - booked)
      if (delta !== 0) perMember.set(m.lpEntityId, delta)
    }
    if (perMember.size === 0) continue

    // Carry marks up the carry receivable (1600); every other performance line marks up the
    // unrealized-gain-on-investment account (1550). Neither touches 1500, so it stays at cost.
    const assetId = line.bucket === 'carriedInterest' ? carryReceivableId : unrealizedInFundId
    const entry = buildAssociateMarkupEntry(
      { fundId, entryDate: periodEnd, memo: `${line.label} from ${links.map(l => l.servesVehicle).join(', ')} at ${periodEnd} NAV` },
      perMember,
      capMap,
      assetId,
      line.sourceType,
    )
    entry.sourceRef = sourceRef
    const result = await persistEntry(admin, fundId, group, userId, entry, 'posted')
    if ('error' in result) return { error: result.error }
    if (result.entryId) entryIds.push(result.entryId)
  }
  return { entryIds }
}

/**
 * The capital postings an associate markup has already booked: those on entries that also post to
 * the markup asset accounts (1550 and 1600, or 1500 on an older chart), plus carry paid out, which
 * the caller adds back to the carry line. @internal Exported for tests.
 */
export function markupPostings<P extends { entryId?: string; sourceType?: string | null }>(postings: P[], markupEntryIds: Set<string>): P[] {
  const markupTypes = new Set(ASSOCIATE_MARKUP_LINES.map(l => l.sourceType))
  return postings.filter(p =>
    p.sourceType === 'carry_distribution' ||
    (!!p.entryId && markupEntryIds.has(p.entryId) && markupTypes.has(p.sourceType ?? '')))
}

/** Ids of the entries on this vehicle's books that post to any of these accounts. */
async function entriesTouching(admin: SupabaseClient, fundId: string, group: string, accountIds: string[]): Promise<Set<string>> {
  const ids = Array.from(new Set(accountIds))
  const rows = await fetchAllRows<any>((f, t) => admin.from('journal_postings' as any)
    .select('id, journal_entry_id').eq('book', ACTUAL_BOOK).eq('fund_id', fundId).eq('portfolio_group', group).in('account_id', ids).order('id').range(f, t))
  return new Set(rows.map(r => r.journal_entry_id as string))
}

export interface CloseEntryLine {
  accountCode: string
  accountName: string
  /** The LP/partner this posting hits, when it's a per-partner (capital-account) line. */
  lpName: string | null
  amount: number
}
export interface CloseEntry {
  id: string
  entryDate: string
  memo: string | null
  sourceType: string | null
  /** 'posting' = allocated when its source entry was posted; 'close' = posted by the close itself. */
  allocatedOn: 'close' | 'posting'
  lines: CloseEntryLine[]
}

/**
 * The allocation transactions a close posted for one period — every journal entry it wrote,
 * with its postings resolved to account and partner names. This is what the preview showed,
 * but read back from the LEDGER after the fact (re-running the preview can't reproduce it: the
 * close moves the period's P&L into capital, so a re-preview nets to zero). Found by the close's
 * deterministic `source_ref = close:<periodId>`.
 */
export async function loadCloseEntries(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  periodId: string,
): Promise<CloseEntry[]> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  if (!vehicleId) return []
  const { data: period } = await admin.from('fiscal_periods' as any)
    .select('period_start, period_end').eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('id', periodId).maybeSingle()
  const [{ data: entries }, { data: onPosting }] = await Promise.all([
    admin
      .from('journal_entries' as any)
      .select('id, entry_date, memo, source_type')
      .eq('book', ACTUAL_BOOK)
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('source_ref', `close:${periodId}`).eq('status', 'posted')
      .order('entry_date', { ascending: true }),
    // Most P&L is allocated when it is posted, not at close (continuous-allocation.ts). Those
    // allocation entries are part of what the period's partners received, so they are listed too.
    period
      ? admin
        .from('journal_entries' as any)
        .select('id, entry_date, memo, source_type')
        .eq('book', ACTUAL_BOOK)
        .eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('status', 'posted')
        .like('source_ref', 'allocation:%')
        .gte('entry_date', (period as any).period_start).lte('entry_date', (period as any).period_end)
        .order('entry_date', { ascending: true })
      : Promise.resolve({ data: [] as any[] }),
  ])
  const kindById = new Map<string, 'close' | 'posting'>()
  for (const e of (entries as any[]) ?? []) kindById.set(e.id, 'close')
  for (const e of (onPosting as any[]) ?? []) kindById.set(e.id, 'posting')
  const entryRows = [...((onPosting as any[]) ?? []), ...((entries as any[]) ?? [])]
  if (entryRows.length === 0) return []

  const [{ data: postings }, { data: accts }, { data: ents }] = await Promise.all([
    admin.from('journal_postings' as any).select('journal_entry_id, account_id, amount, lp_entity_id').eq('book', ACTUAL_BOOK).eq('fund_id', fundId).in('journal_entry_id', entryRows.map(e => e.id)),
    admin.from('chart_of_accounts' as any).select('id, code, name').eq('fund_id', fundId).eq('vehicle_id', vehicleId),
    admin.from('lp_entities' as any).select('id, entity_name').eq('fund_id', fundId),
  ])
  const acctById = new Map(((accts as any[]) ?? []).map(a => [a.id as string, a]))
  const nameById = new Map(((ents as any[]) ?? []).map(e => [e.id as string, e.entity_name as string]))

  const linesByEntry = new Map<string, CloseEntryLine[]>()
  for (const p of ((postings as any[]) ?? [])) {
    const a = acctById.get(p.account_id)
    const list = linesByEntry.get(p.journal_entry_id) ?? []
    list.push({
      accountCode: a?.code ?? '',
      accountName: a?.name ?? '',
      lpName: p.lp_entity_id ? (nameById.get(p.lp_entity_id) ?? null) : null,
      amount: Number(p.amount),
    })
    linesByEntry.set(p.journal_entry_id, list)
  }

  return entryRows.map(e => ({
    id: e.id as string,
    entryDate: e.entry_date as string,
    memo: (e.memo ?? null) as string | null,
    sourceType: (e.source_type ?? null) as string | null,
    allocatedOn: kindById.get(e.id) ?? 'close',
    lines: linesByEntry.get(e.id) ?? [],
  }))
}

/**
 * Reopen a period and reverse its allocation: void every entry the close posted
 * (found by source_ref), then unlock the range. The books return exactly to their
 * pre-close state — P&L untouched, capital accounts back to contributions only.
 */
export async function reopenPeriodWithReversal(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  periodId: string
): Promise<{ ok: true; voided: number } | { error: string }> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)

  // Periods must be reopened newest-first. A later period's allocation was computed
  // from the books as they stood AFTER this one — on a capital-balance basis it
  // literally depends on this period's allocation entries. Reopening out of order
  // would leave those later allocations silently computed from a state that no longer
  // exists.
  const { data: self } = await admin
    .from('fiscal_periods' as any)
    .select('period_end')
    .eq('id', periodId)
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .maybeSingle()
  if (!self) return { error: 'Period not found' }

  const { data: later } = await admin
    .from('fiscal_periods' as any)
    .select('period_start, period_end, label')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .eq('status', 'closed')
    .gt('period_start', (self as any).period_end)
    .order('period_start', { ascending: true })

  const blocking = ((later as any[]) ?? [])[0]
  if (blocking) {
    return {
      error: `Reopen later periods first — ${blocking.label ?? `${blocking.period_start} → ${blocking.period_end}`} is still closed, and its allocation was computed on top of this one.`,
    }
  }

  // UNLOCK FIRST, then void. The order matters: the database now refuses any write to an
  // entry dated inside a CLOSED period (migration 20260714000004), so voiding before
  // unlocking would have the reopen refuse itself.
  //
  // The failure mode is also better this way round. If the void half fails, the period is
  // open with its allocation entries still posted — which the next close repairs, because
  // `closePeriodWithAllocation` voids any pre-existing `close:<periodId>` entries before it
  // posts. The old order could leave a period LOCKED with its allocation already reversed:
  // capital accounts wrong, and no way to fix them without reopening again.
  const unlock = (values: Record<string, unknown>) => admin
    .from('fiscal_periods' as any)
    .update(values)
    .eq('id', periodId)
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
  // The bundle stays in close_bundles as the record of that close; the period no longer claims it.
  let { error: openErr } = await unlock({ status: 'open', closed_at: null, snapshot_text: null, close_bundle_sha256: null })
  if (isMissingSchema(openErr)) ({ error: openErr } = await unlock({ status: 'open', closed_at: null, snapshot_text: null }))
  if (openErr) return { error: openErr.message }

  const voided = await voidCloseEntries(admin, fundId, vehicleId, periodId)
  if ('error' in voided) return voided
  await admin.from('close_reviews' as any)
    .update({ status: 'reopened', updated_at: new Date().toISOString() })
    .eq('fiscal_period_id', periodId).eq('fund_id', fundId)

  return { ok: true, voided: voided.count }
}

/**
 * Reopen a period AND every closed period after it, newest-first.
 *
 * `reopenPeriodWithReversal` refuses out-of-order reopens for a good reason (see there), but
 * that reason is the system's, not the user's. Asking someone to click "Reopen" once per month
 * back through two years of closes to reach the one they want is the same as refusing. So this
 * walks the closed periods from the newest down to the target and reopens each in turn — the
 * exact order the single-period guard demands. `closeThrough` runs the other way, month by
 * month forward; this is its mirror.
 *
 * Stops at the first failure: everything after the failing period is already open, the
 * failing one and everything before it are still closed, and the error says which.
 */
export async function reopenThrough(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  target: { periodId: string } | { fromDate: string }
): Promise<{ ok: true; reopened: number; voided: number; issuedK1Years: number[]; reopenedPeriods: string[] } | { error: string }> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)

  // Either a row ("this period and everything after it") or a date ("every close that
  // covers this date or comes after it") — the mirror of closing through a date.
  let cutoff: string
  if ('periodId' in target) {
    const { data: row } = await admin
      .from('fiscal_periods' as any)
      .select('period_start')
      .eq('id', target.periodId)
      .eq('fund_id', fundId)
      .eq('vehicle_id', vehicleId)
      .maybeSingle()
    if (!row) return { error: 'Period not found' }
    cutoff = (row as any).period_start
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(target.fromDate ?? '')) return { error: 'A valid date is required' }
    cutoff = target.fromDate
  }

  const { data: closed } = await admin
    .from('fiscal_periods' as any)
    .select('id, period_start, period_end, label')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .eq('status', 'closed')
    .gte('period_end', cutoff)
    .order('period_start', { ascending: false })
  if (!closed?.length) return { error: 'No closed period covers or follows that date' }

  // The tax years these periods fall in. A CLOSED tax year locks its books for the K-1s issued on
  // them, so reopening a period inside one is refused until the tax year is reopened — with a
  // reason, on the Tax page. An open tax year with issued K-1s is allowed (correcting one is why
  // people reopen) and reported, so the caller can say those K-1s may now need amending.
  const years = Array.from(new Set(((closed as any[]) ?? []).map(p => Number(String(p.period_end).slice(0, 4))))).sort()
  const [{ data: taxCloses }, { data: issued }] = await Promise.all([
    admin.from('tax_year_closes' as any).select('tax_year, status').eq('fund_id', fundId).eq('vehicle_id', vehicleId).in('tax_year', years),
    admin.from('k1_packages' as any).select('tax_year').eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('status', 'final').in('tax_year', years),
  ])
  const lockedYears = ((taxCloses as any[]) ?? []).filter(r => r.status === 'closed').map(r => Number(r.tax_year)).sort()
  if (lockedYears.length > 0) {
    return { error: `Tax year ${lockedYears.join(', ')} is closed. Reopen it on the Tax page (a reason is required) before reopening its periods.` }
  }
  const issuedK1Years = Array.from(new Set(((issued as any[]) ?? []).map(r => Number(r.tax_year)))).sort()

  let reopened = 0
  let voided = 0
  const reopenedPeriods: string[] = []
  for (const p of ((closed as any[]) ?? [])) {
    const r = await reopenPeriodWithReversal(admin, fundId, group, p.id)
    if ('error' in r) {
      const label = p.label ?? `${p.period_start} → ${p.period_end}`
      return { error: `Reopened ${reopened} ${reopened === 1 ? 'period' : 'periods'}, then ${label} failed: ${r.error}` }
    }
    reopened += 1
    voided += r.voided
    reopenedPeriods.push(`${p.period_start}→${p.period_end}`)
  }
  return { ok: true, reopened, voided, issuedK1Years, reopenedPeriods }
}

/**
 * Void every entry a close posted for this period, found by `source_ref`.
 *
 * Void rather than delete: the allocation is derived and can be recomputed, but the audit
 * trail of having closed and reopened is not.
 *
 * Shared by reopen and by close itself — close calls it BEFORE posting, which is what makes
 * a re-close idempotent instead of doubling every partner's allocation.
 */
async function voidCloseEntries(
  admin: SupabaseClient,
  fundId: string,
  vehicleId: string | null,
  periodId: string
): Promise<{ count: number } | { error: string }> {
  const { data: entries, error: findErr } = await admin
    .from('journal_entries' as any)
    .select('id')
    .eq('book', ACTUAL_BOOK)
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .eq('source_ref', `close:${periodId}`)
    .neq('status', 'void')
  if (findErr) return { error: findErr.message }

  const ids = ((entries as any[]) ?? []).map(e => e.id)
  if (ids.length === 0) return { count: 0 }

  for (const id of ids) {
    const linked = await setGeneratedAllocationStatus(admin, fundId, id, 'void')
    if (linked.error) return { error: linked.error }
  }
  const { error: voidErr } = await admin
    .from('journal_entries' as any)
    .update({ status: 'void', posted_at: null })
    .in('id', ids)
    .eq('fund_id', fundId)
  if (voidErr) return { error: voidErr.message }

  return { count: ids.length }
}

/** Entries above this many are checked against one full read of the vehicle's allocation rows
 *  rather than by id, which would take more round trips than the pages. */
const ALLOCATION_BY_ID_LIMIT = 4000

/**
 * The allocation rows (id, source_entry_id) whose source is one of `entryIds`: by id, 200 at a
 * time and a few chunks at once, or, for more entries than that is worth, the whole vehicle's
 * rows read in pages and cut to them. A failed read throws.
 */
async function allocationRowsFor(admin: SupabaseClient, fundId: string, vehicleId: string, entryIds: string[]): Promise<any[]> {
  if (entryIds.length === 0) return []
  if (entryIds.length > ALLOCATION_BY_ID_LIMIT) {
    const wanted = new Set(entryIds)
    return (await fetchAllRows<any>((from, to) => admin.from('journal_entry_allocations' as any)
      .select('id, source_entry_id').eq('fund_id', fundId).eq('vehicle_id', vehicleId)
      .order('id', { ascending: true }).range(from, to))).filter(r => wanted.has(r.source_entry_id))
  }
  const chunks: string[][] = []
  for (let i = 0; i < entryIds.length; i += 200) chunks.push(entryIds.slice(i, i + 200))
  const out: any[][] = new Array(chunks.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, async () => {
    while (next < chunks.length) {
      const i = next++
      out[i] = await fetchAllRows<any>((from, to) => admin.from('journal_entry_allocations' as any)
        .select('id, source_entry_id').eq('fund_id', fundId).eq('vehicle_id', vehicleId).in('source_entry_id', chunks[i])
        .order('id', { ascending: true }).range(from, to))
    }
  }))
  return out.flat()
}
