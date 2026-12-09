// Run the reconciliation behind a quarterly LP letter for one vehicle and quarter end, and keep it.
//
// Reads the vehicle's books and portfolio through the statement package (the same schedule of
// investments, capital accounts and fund register the statements use), the documents behind its
// marks, its last final letter's figure set and its statement review, plus whatever the caller
// supplies: an outside trial balance and journal (QuickBooks or Carta, read with the assistant's own
// connector, as import_journal takes them) and figures read from the administrator. The checks are
// pure (checks.ts); explanations people gave carry over (applyExplanations). A run with nothing open
// freezes the quarter's figure set (figure-set.ts).

import { loadVehicleRecordSource } from '@/lib/admin-reporting/load'
import { pullReferenceFromAdmin } from '@/lib/admin-reporting/adapters'
import type { SupabaseClient } from '@supabase/supabase-js'
import { done, dbFail, fail, type Outcome } from '@/lib/service-outcome'
import { computePayload, loadLedgerData } from '@/lib/accounting/statement-package'
import { customPeriod } from '@/lib/accounting/statement-period'
import { computeCapitalAccounts, totalNav } from '@/lib/accounting/capital-account'
import { accountBalances, normalBalance } from '@/lib/accounting/ledger'
import { loadResolvedCommitments } from '@/lib/accounting/terms'
import { computeFofFromRaw, ledgerCarryingByHolding } from '@/lib/portfolio/fof-load'
import { markSourceOf } from '@/lib/portfolio/mark-status'
import { parseQbTrialBalance, type QbTrialBalanceRow } from '@/lib/accounting/quickbooks/tie-out'
import { loadTieOut } from '@/lib/accounting/quickbooks/tie-out-load'
import { parseQbJournal, normalizeQbTransactions, type QbTransaction } from '@/lib/accounting/quickbooks/parse-journal'
import { importQbJournal } from '@/lib/accounting/quickbooks/import-journal'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { loadReconciliationStatus } from '@/lib/statement-review/status'
import { blocking, findingKey } from '@/lib/statement-review/workflow'
import {
  administrator, applyExplanations, cashEvents, externalGl, glCompleteness, marksToDocuments, portfolioToLedger,
  rollForward, tokenPricing,
  type CashEvent, type CompletenessInput, type DirectMarkInput, type Explanation, type FundMarkInput, type TieOutInput,
  type TokenInput, type UnnoticedTxn, type UnpostedImport,
} from './checks'
import { loadLetterCheckSettings } from './settings'
import { latestFigureChange } from './watermark'
import { summarize, type CheckResult, type HoldingValuation, type StoredReconciliation } from './types'
import { freezeFigureSet, latestFigureSet, type FigureSetVehicle, type FigureSetHolding } from './figure-set'

const r2 = (n: number) => Math.round(n * 100) / 100
const ISO = /^\d{4}-\d{2}-\d{2}$/
type Source = 'quickbooks' | 'carta'
const SOURCES: Source[] = ['quickbooks', 'carta']

/** A calendar quarter end, or the reason it isn't one. */
export function checkQuarterEnd(v: unknown): string | null {
  if (typeof v !== 'string' || !ISO.test(v)) return 'quarter_end must be a date (YYYY-MM-DD).'
  if (!['03-31', '06-30', '09-30', '12-31'].includes(v.slice(5))) return 'quarter_end must be a calendar quarter end (03-31, 06-30, 09-30 or 12-31).'
  return null
}

export function quarterStartOf(quarterEnd: string): string {
  const m = Number(quarterEnd.slice(5, 7)) - 2
  return `${quarterEnd.slice(0, 4)}-${String(m).padStart(2, '0')}-01`
}

export interface OutsideLedgerInput {
  source: Source
  /** The trial balance at the quarter end: rows, or a report export as text. */
  trial_balance?: { rows?: { account: string; debit?: number; credit?: number; balance?: number }[]; text?: string } | null
  /** The journal for the quarter and since: transactions as import_journal takes them, or a report export. */
  journal?: { transactions?: unknown[]; text?: string } | null
  /** Where it was read: the connector, the report and its dates. Kept with the run. */
  read_with?: string
}

export interface AdministratorFigures {
  /** Who and how: "Carta, dwh query FUND_ADMIN.… as of 2026-09-30". Kept with the run. */
  source: string
  as_of: string
  cash?: number | null
  nav?: number | null
  investments_cost?: number | null
  investments_value?: number | null
  holdings?: { name: string; cost?: number | null; fair_value?: number | null }[]
}

export interface RunRequest {
  quarterEnd: string
  outsideLedgers?: OutsideLedgerInput[]
  administrator?: AdministratorFigures | null
  /**
   * With no administrator figures given, read them from the vehicle's administrator with the
   * asking member's own connection, where its built-in pull reads cash and investments (Carta's
   * does). Default true; false skips the pull.
   */
  pullAdministrator?: boolean
}

function trialRows(tb: NonNullable<OutsideLedgerInput['trial_balance']>): { rows: QbTrialBalanceRow[]; errors: string[] } {
  if (typeof tb.text === 'string' && tb.text.trim()) return parseQbTrialBalance(tb.text)
  if (!Array.isArray(tb.rows)) return { rows: [], errors: ['trial_balance needs rows or text.'] }
  const rows: QbTrialBalanceRow[] = []
  for (const r of tb.rows) {
    if (!r || typeof r.account !== 'string' || !r.account.trim()) return { rows: [], errors: ['Each trial balance row needs an account.'] }
    let debit = Number(r.debit ?? 0)
    let credit = Number(r.credit ?? 0)
    if (r.balance != null && r.debit == null && r.credit == null) {
      const b = Number(r.balance)
      debit = b > 0 ? b : 0
      credit = b < 0 ? -b : 0
    }
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) return { rows: [], errors: [`The trial balance row for ${r.account} has an amount that is not a number.`] }
    rows.push({ account: r.account.trim(), debit: Math.abs(debit), credit: Math.abs(credit) })
  }
  return { rows, errors: [] }
}

function journalTransactions(j: NonNullable<OutsideLedgerInput['journal']>): { transactions: QbTransaction[]; errors: string[] } {
  if (Array.isArray(j.transactions)) return normalizeQbTransactions(j.transactions as any)
  if (typeof j.text === 'string' && j.text.trim()) return parseQbJournal(j.text)
  return { transactions: [], errors: ['journal needs transactions or text.'] }
}

const txnAmount = (t: any): number =>
  t.transaction_type === 'proceeds'
    ? Number(t.proceeds_received ?? 0)
    : Math.abs(Number(t.investment_cost ?? 0) + Number(t.fee_amount ?? 0))

/** Everything a run reads, then the checks. Exported for the figure set's freeze to share. */
export async function reconcile(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, vehicle: { id: string; name: string }, req: RunRequest,
  today = new Date().toISOString().slice(0, 10),
): Promise<Outcome<{ checks: CheckResult[]; holdings: HoldingValuation[]; inputs: Record<string, unknown>; vehicleFigures: FigureSetVehicle; holdingFigures: FigureSetHolding[] }>> {
  const bad = checkQuarterEnd(req.quarterEnd)
  if (bad) return fail(400, bad)
  const quarterEnd = req.quarterEnd
  const quarterStart = quarterStartOf(quarterEnd)
  const settings = await loadLetterCheckSettings(admin, ctx.fundId, vehicle.id)
  const tol = settings.tolerance
  const db = admin as any
  const inputs: Record<string, unknown> = { tolerance: tol, mode: settings.mode }

  // --- The books, the portfolio and the register, as the statements read them.
  let data: Awaited<ReturnType<typeof loadLedgerData>>
  try { data = await loadLedgerData(admin, ctx.fundId, vehicle.name) } catch (e) { return dbFail(e as Error, 'letter-reconciliation-ledger') }
  const payload = computePayload(data, customPeriod(quarterStart, quarterEnd))
  const soiRows = payload.scheduleOfInvestments.source === 'tracker' ? payload.scheduleOfInvestments.rows : []
  const upToQe = data.postings.filter(p => !p.entryDate || p.entryDate <= quarterEnd)
  const hasBooks = data.accounts.length > 0 && data.postings.length > 0
  const balances = accountBalances(upToQe)
  const cash = hasBooks ? r2(data.accounts.filter(a => a.subtype === 'cash').reduce((s, a) => s + normalBalance(a, balances.get(a.id) ?? 0), 0)) : null
  const navAtQe = data.capitalPostings.length ? r2(totalNav(computeCapitalAccounts(data.capitalPostings, { end: quarterEnd }))) : null

  // --- 1 and 2: the outside ledgers the vehicle maps from, against what the caller supplied.
  const { data: mapRows, error: mapError } = await db.from('qb_account_mappings')
    .select('source, excluded').eq('fund_id', ctx.fundId).eq('vehicle_id', vehicle.id)
  if (mapError) return dbFail(mapError, 'letter-reconciliation-mappings')
  const keeps = SOURCES.filter(s => ((mapRows as any[]) ?? []).some(r => (r.source ?? 'quickbooks') === s && !r.excluded))
  const tieOuts: TieOutInput[] = []
  const completeness: CompletenessInput[] = []
  const ledgerInputs: Record<string, unknown>[] = []
  for (const given of req.outsideLedgers ?? []) {
    if (!SOURCES.includes(given?.source)) return fail(400, 'Each outside ledger needs source quickbooks or carta.')
    const note: Record<string, unknown> = { source: given.source, read_with: typeof given.read_with === 'string' ? given.read_with.slice(0, 300) : null }
    if (given.trial_balance) {
      const { rows, errors } = trialRows(given.trial_balance)
      if (errors.length) return fail(400, `${given.source} trial balance: ${errors.join(' ')}`)
      try {
        const t = await loadTieOut(admin, ctx.fundId, vehicle.id, quarterEnd, rows, given.source)
        tieOuts.push({ source: given.source, lines: t.lines, unmapped: t.unmappedBalances, accountsCompared: t.accountsCompared })
      } catch (e) { return dbFail(e as Error, 'letter-reconciliation-tie-out') }
      note.trial_balance_rows = rows.length
    }
    if (given.journal) {
      const { transactions, errors } = journalTransactions(given.journal)
      if (!transactions.length && errors.length) return fail(400, `${given.source} journal: ${errors.join(' ')}`)
      try {
        const dry = await importQbJournal(admin, {
          fundId: ctx.fundId, group: vehicle.name, source: given.source, userId: ctx.userId, transactions,
          parseErrors: errors, dryRun: true, includeLp: false,
        })
        if ('reviewRequired' in dry || !dry.dryRun) return fail(500, 'The journal could not be compared with the books.')
        completeness.push({
          source: given.source,
          unimported: dry.unimported.map(u => ({ date: u.entryDate, memo: u.memo, ref: u.sourceRef, amount: u.amount })),
          skipped: dry.errors,
        })
      } catch (e) { return fail(400, `${given.source} journal: ${(e as Error).message}`) }
      note.journal_transactions = transactions.length
    }
    ledgerInputs.push(note)
  }
  inputs.outside_ledgers = ledgerInputs
  const { data: draftRows } = await db.from('journal_entries').select('id, entry_date, memo, source_type')
    .eq('fund_id', ctx.fundId).eq('vehicle_id', vehicle.id).eq('book', ACTUAL_BOOK).eq('status', 'draft')
    .in('source_type', SOURCES).lte('entry_date', quarterEnd).limit(200)
  const unposted: UnpostedImport[] = ((draftRows as any[]) ?? []).map(e => ({ id: e.id, date: String(e.entry_date), memo: e.memo ?? null, source: e.source_type === 'carta' ? 'Carta' : 'QuickBooks' }))

  // --- 3 and 4: the fund register, its notices and statements, and the documents behind them.
  const raw = data.fofRaw
  const holdingNames = new Map<string, string>([
    ...(data.companies as any[]).map(c => [c.id as string, c.name as string] as [string, string]),
    ...(raw?.holdings ?? []).map(h => [h.id, h.name] as [string, string]),
  ])
  const events = (raw?.events ?? []).filter((e: any) => e.event_date >= quarterStart && e.event_date <= today)
  const eventTxnIds = events.map((e: any) => e.investment_transaction_id).filter(Boolean) as string[]
  const fundIds = new Set((raw?.holdings ?? []).map(h => h.id))
  const { data: windowTxns, error: txnError } = await db.from('investment_transactions')
    .select('id, company_id, transaction_type, transaction_date, investment_cost, fee_amount, proceeds_received, adopted_entry_id, document_id, current_share_price, unrealized_value_change, share_price, valuation_change_source')
    .eq('fund_id', ctx.fundId).eq('portfolio_group', vehicle.name).lte('transaction_date', today)
  if (txnError) return dbFail(txnError, 'letter-reconciliation-transactions')
  const txns = (windowTxns as any[]) ?? []
  const txnById = new Map(txns.map(t => [t.id as string, t]))
  const refs = eventTxnIds.map(id => `txn:${id}`)
  const adopted = eventTxnIds.map(id => txnById.get(id)?.adopted_entry_id).filter(Boolean) as string[]
  const entryRows: any[] = []
  for (const [col, list] of [['source_ref', refs], ['id', adopted]] as const) {
    for (let i = 0; i < list.length; i += 200) {
      const { data: rows } = await db.from('journal_entries').select('id, entry_date, status, source_ref')
        .eq('fund_id', ctx.fundId).eq('book', ACTUAL_BOOK).in(col, list.slice(i, i + 200))
      entryRows.push(...((rows as any[]) ?? []))
    }
  }
  const entryAmounts = new Map<string, number>()
  const entryIds = entryRows.map(e => e.id)
  for (let i = 0; i < entryIds.length; i += 200) {
    const { data: ps } = await db.from('journal_postings').select('journal_entry_id, amount').eq('fund_id', ctx.fundId).eq('book', ACTUAL_BOOK).in('journal_entry_id', entryIds.slice(i, i + 200))
    for (const p of (ps as any[]) ?? []) if (Number(p.amount) > 0) entryAmounts.set(p.journal_entry_id, r2((entryAmounts.get(p.journal_entry_id) ?? 0) + Number(p.amount)))
  }
  const entryFor = (txnId: string) => {
    const t = txnById.get(txnId)
    const e = entryRows.find(x => x.source_ref === `txn:${txnId}`) ?? (t?.adopted_entry_id ? entryRows.find(x => x.id === t.adopted_entry_id) : null)
    return e ? { id: e.id, date: String(e.entry_date), amount: entryAmounts.get(e.id) ?? 0, status: String(e.status) } : null
  }
  const cash3: CashEvent[] = events.map((e: any) => {
    const t = e.investment_transaction_id ? txnById.get(e.investment_transaction_id) : null
    return {
      id: e.id, companyName: holdingNames.get(e.company_id) ?? 'Fund holding', kind: e.kind, date: String(e.event_date), amount: Number(e.amount),
      status: e.status === 'confirmed' ? 'confirmed' : 'draft', documentId: e.document_id ?? null,
      memoOnly: e.status === 'confirmed' && !e.investment_transaction_id && !!data.earliest && e.event_date < data.earliest,
      txn: t ? { id: t.id, date: t.transaction_date ? String(t.transaction_date) : null, amount: txnAmount(t), entry: entryFor(t.id) } : null,
    }
  })
  const noticed = new Set(eventTxnIds)
  const unnoticed: UnnoticedTxn[] = txns
    .filter(t => fundIds.has(t.company_id) && (t.transaction_type === 'investment' || t.transaction_type === 'proceeds') && !noticed.has(t.id)
      && t.transaction_date >= quarterStart)
    .map(t => ({ id: t.id, companyName: holdingNames.get(t.company_id) ?? 'Fund holding', type: t.transaction_type === 'proceeds' ? 'distribution' : 'call', date: String(t.transaction_date), amount: txnAmount(t) }))

  const navTxnIds = new Set((raw?.navs ?? []).map((n: any) => n.investment_transaction_id).filter(Boolean) as string[])
  const fundMarks: FundMarkInput[] = []
  const positionsAtQe = raw ? computeFofFromRaw(raw, quarterEnd).positions : []
  for (const pos of positionsAtQe) {
    const stmt = (raw!.navs as any[]).filter(n => n.company_id === pos.companyId && n.as_of_date <= quarterEnd)
      .sort((a, b) => String(a.as_of_date).localeCompare(String(b.as_of_date))).at(-1) ?? null
    let booksAtStatement: FundMarkInput['booksAtStatement'] = null
    if (stmt) {
      const at = computeFofFromRaw(raw!, String(stmt.as_of_date)).positions.find(p => p.companyId === pos.companyId)
      const carrying = hasBooks
        ? ledgerCarryingByHolding(data.accounts, data.postings.filter(p => !p.entryDate || p.entryDate <= String(stmt.as_of_date))).get(pos.companyId) ?? null
        : null
      booksAtStatement = { carrying, contributed: at?.contributed ?? 0, distributed: at?.distributed ?? 0 }
    }
    const manual = txns.filter(t => t.company_id === pos.companyId && t.transaction_date <= quarterEnd && (!stmt || t.transaction_date > stmt.as_of_date)
      && markSourceOf(t, navTxnIds) && markSourceOf(t, navTxnIds) !== 'nav_statement')
      .sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date))).at(-1)
    fundMarks.push({
      companyId: pos.companyId, name: pos.name, commitment: pos.commitment,
      statement: stmt ? {
        id: stmt.id, asOf: String(stmt.as_of_date), nav: Number(stmt.reported_nav), documentId: stmt.document_id ?? null,
        reportedContributions: stmt.reported_contributions == null ? null : Number(stmt.reported_contributions),
        reportedDistributions: stmt.reported_distributions == null ? null : Number(stmt.reported_distributions),
      } : null,
      booksAtStatement,
      laterManualMark: manual ? { date: String(manual.transaction_date), documentId: manual.document_id ?? null } : null,
    })
  }
  const directs: DirectMarkInput[] = []
  const tokens: TokenInput[] = []
  for (const row of soiRows.filter(r => r.companyId && r.holdingType !== 'fund')) {
    const marks = txns.filter(t => t.company_id === row.companyId && t.transaction_date && t.transaction_date <= quarterEnd && markSourceOf(t, navTxnIds))
      .sort((a, b) => String(a.transaction_date).localeCompare(String(b.transaction_date)))
    const last = marks.at(-1)
    const kind = row.holdingType === 'crypto' ? 'token' as const : 'company' as const
    const priceSource = last && kind === 'token' && last.valuation_change_source === 'quote' ? 'market quote' : null
    directs.push({ companyId: row.companyId!, name: row.name, kind, markDate: last ? String(last.transaction_date) : null, documentId: last?.document_id ?? null, priceSource })
    if (kind === 'token') {
      tokens.push({
        companyId: row.companyId!, name: row.name,
        walletUnits: row.chain?.observedUnits ?? null, recordedUnits: row.shares ?? null,
        price: row.sharePrice ?? null, priceDate: last ? String(last.transaction_date) : null, priceSource, value: row.fairValue,
      })
    }
  }

  // --- 5: the portfolio's holdings against the books' investment accounts.
  const ledgerByHolding = hasBooks ? new Map<string, { cost: number; marks: number }>() : null
  if (ledgerByHolding) {
    const byAccount = new Map(data.accounts.map(a => [a.id, a]))
    for (const p of upToQe) {
      const a = byAccount.get(p.accountId)
      if (!a?.companyId || (a.subtype !== 'investment' && a.subtype !== 'unrealized')) continue
      const cur = ledgerByHolding.get(a.companyId) ?? { cost: 0, marks: 0 }
      if (a.subtype === 'investment') cur.cost = r2(cur.cost + p.amount)
      else cur.marks = r2(cur.marks + p.amount)
      ledgerByHolding.set(a.companyId, cur)
    }
    for (const [id, v] of [...ledgerByHolding]) if (Math.abs(v.cost) < 0.005 && Math.abs(v.marks) < 0.005) ledgerByHolding.delete(id)
  }
  const portfolioHoldings = soiRows.filter(r => r.companyId).map(r => ({ companyId: r.companyId!, name: r.name, cost: r.cost, value: r.fairValue }))

  // --- 7: roll-forward from the last final letter's figure set.
  const commitments = await loadResolvedCommitments(admin, ctx.fundId, vehicle.name, quarterEnd).catch(() => new Map<string, number>())
  const committed = commitments.size ? r2([...commitments.values()].reduce((s, v) => s + Number(v), 0)) : null
  const itd = data.capitalPostings.length ? computeCapitalAccounts(data.capitalPostings, { end: quarterEnd }) : null
  const contributedItd = itd ? r2([...itd.values()].reduce((s, a) => s + a.contributions, 0)) : null
  const distributedItd = itd ? r2([...itd.values()].reduce((s, a) => s - a.distributions, 0)) : null
  const { data: lastLetters } = await db.from('lp_letters').select('id, period_year, period_quarter, period_label, figure_set_id, status')
    .eq('fund_id', ctx.fundId).eq('portfolio_group', vehicle.name).eq('status', 'final')
    .order('period_year', { ascending: false }).order('period_quarter', { ascending: false }).limit(12)
  const qeYear = Number(quarterEnd.slice(0, 4))
  const qeQuarter = Math.ceil(Number(quarterEnd.slice(5, 7)) / 3)
  const prevLetter = ((lastLetters as any[]) ?? []).find(l => l.period_year < qeYear || (l.period_year === qeYear && l.period_quarter < qeQuarter)) ?? null
  let previous: Parameters<typeof rollForward>[0]['previous'] = null
  let activity: Parameters<typeof rollForward>[0]['activity'] = null
  if (prevLetter?.figure_set_id) {
    const { data: set } = await db.from('letter_figure_sets').select('quarter_end, figures').eq('id', prevLetter.figure_set_id).maybeSingle()
    if (set) {
      const v = (set.figures?.vehicle ?? {}) as Partial<FigureSetVehicle>
      previous = { quarterEnd: String(set.quarter_end), nav: v.nav?.value ?? null, contributedItd: v.contributions_itd?.value ?? null, committed: v.committed?.value ?? null }
      if (data.capitalPostings.length) {
        const dayAfter = new Date(Date.parse(`${set.quarter_end}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
        const acc = computeCapitalAccounts(data.capitalPostings, { start: dayAfter, end: quarterEnd })
        activity = {
          beginning: [...acc.values()].reduce((s, a) => s + a.beginning, 0),
          contributions: [...acc.values()].reduce((s, a) => s + a.contributions, 0),
          ending: [...acc.values()].reduce((s, a) => s + a.ending, 0),
        }
      }
    }
  }

  // --- 8: the administrator: its statement review for the quarter, and figures read from it.
  const status = await loadReconciliationStatus(admin, ctx.fundId, { visible: undefined, quarterEnd, vehicle: vehicle.name })
  const recon = 'error' in status ? null : status.vehicles[0] ?? null
  let review: Parameters<typeof administrator>[0]['review'] = null
  if (recon?.review) {
    const { data: rv } = await db.from('statement_reviews').select('id, findings, signed_off_at').eq('id', recon.review.id).maybeSingle()
    const findings = Array.isArray(rv?.findings) ? rv.findings : []
    review = {
      id: recon.review.id, signedOff: !!rv?.signed_off_at,
      open: rv?.signed_off_at ? [] : blocking(findings).filter((f: any) => f.severity === 'error').map((f: any) => ({
        key: f.key ?? findingKey(f), subject: f.subject?.label ?? 'Finding', message: f.message,
        stated: f.stated ?? null, expected: f.expected ?? null, difference: f.difference ?? null,
      })),
    }
  }
  const reference: Parameters<typeof administrator>[0]['reference'] = []
  let af = req.administrator
  if (!af && req.pullAdministrator !== false && ctx.userId && recon && recon.state !== 'not_expected') {
    const pulled = await pulledAdministrator(admin, ctx.fundId, ctx.userId, vehicle.id, quarterEnd)
    if (pulled.figures) af = pulled.figures
    else if (pulled.error) inputs.administrator_pull = { error: pulled.error }
  }
  if (af) {
    if (typeof af.source !== 'string' || !af.source.trim()) return fail(400, 'administrator.source must say where the figures were read (the tool, the query and the date).')
    if (af.as_of !== quarterEnd) return fail(400, `administrator.as_of must be the quarter end, ${quarterEnd}.`)
    const src = af.source.trim().slice(0, 300)
    const totalCost = r2(portfolioHoldings.reduce((s, h) => s + h.cost, 0))
    const totalValue = r2(portfolioHoldings.reduce((s, h) => s + h.value, 0))
    if (af.cash != null) reference.push({ subject: 'Cash', theirs: Number(af.cash), ours: cash, source: src })
    if (af.nav != null) reference.push({ subject: 'NAV (partners\' capital)', theirs: Number(af.nav), ours: navAtQe, source: src })
    if (af.investments_cost != null) reference.push({ subject: 'Investments at cost', theirs: Number(af.investments_cost), ours: totalCost, source: src })
    if (af.investments_value != null) reference.push({ subject: 'Investments at fair value', theirs: Number(af.investments_value), ours: totalValue, source: src })
    for (const h of af.holdings ?? []) {
      const ours = portfolioHoldings.find(p => sameHolding(p.name, String(h?.name ?? '')))
      if (h?.cost != null) reference.push({ subject: `${h.name} cost`, theirs: Number(h.cost), ours: ours ? ours.cost : null, source: src })
      if (h?.fair_value != null) reference.push({ subject: `${h.name} fair value`, theirs: Number(h.fair_value), ours: ours ? ours.value : null, source: src })
    }
    inputs.administrator = { source: src, as_of: af.as_of, figures: reference.length }
  }

  const marks = marksToDocuments(fundMarks, directs, quarterEnd, tol)
  let checks: CheckResult[] = [
    ...externalGl(keeps, tieOuts, tol),
    ...glCompleteness(keeps, completeness, unposted),
    ...cashEvents(cash3, unnoticed, { start: quarterStart, through: today }, tol),
    ...marks.checks,
    ...portfolioToLedger({ holdings: portfolioHoldings, ledger: ledgerByHolding }, tol),
    ...tokenPricing(tokens, quarterEnd, tol),
    ...rollForward({
      previous, previousLetter: prevLetter?.period_label ?? null,
      current: { nav: navAtQe, contributedItd, committed }, activity,
    }, tol),
    ...administrator({
      hasAdministrator: !!recon && recon.state !== 'not_expected', administratorName: recon?.administrator ?? null, review, reference,
    }, tol),
  ]

  const { data: expRows } = await db.from('letter_reconciliation_explanations')
    .select('check_key, difference, note, explained_by, explained_at')
    .eq('fund_id', ctx.fundId).eq('vehicle_id', vehicle.id).eq('quarter_end', quarterEnd)
  const explanations: Explanation[] = ((expRows as any[]) ?? []).map(e => ({
    checkKey: e.check_key, difference: e.difference == null ? null : Number(e.difference), note: e.note, by: e.explained_by ?? null, at: String(e.explained_at),
  }))
  checks = applyExplanations(checks, explanations)

  // The figures a letter may use, built from the same reads (frozen only when nothing is open).
  const valuation = new Map(marks.holdings.map(h => [h.companyId, h]))
  const fig = <T,>(value: T, source: string) => ({ value, as_of: quarterEnd, source })
  const vehicleFigures: FigureSetVehicle = {
    committed: fig(committed, 'LP commitments'),
    pct_called: fig(committed && contributedItd != null ? r2(contributedItd / committed * 10_000) / 10_000 : null, 'Contributions since inception / commitments'),
    contributions_itd: fig(contributedItd, 'Partners\' capital accounts'),
    distributions_itd: fig(distributedItd, 'Partners\' capital accounts'),
    investments_cost: fig(r2(portfolioHoldings.reduce((s, h) => s + h.cost, 0)), 'Schedule of investments'),
    investments_value: fig(r2(portfolioHoldings.reduce((s, h) => s + h.value, 0)), 'Schedule of investments'),
    cash: fig(cash, 'Books, cash accounts'),
    nav: fig(navAtQe, 'Partners\' capital accounts'),
  }
  const qeYearStart = quarterStart
  const holdingFigures: FigureSetHolding[] = soiRows.filter(r => r.companyId).map(r => {
    const v = valuation.get(r.companyId!)
    const fp = positionsAtQe.find(p => p.companyId === r.companyId)
    const qEvents = (raw?.events ?? []).filter((e: any) => e.company_id === r.companyId && e.event_date >= qeYearStart && e.event_date <= quarterEnd)
    const kind = r.holdingType === 'fund' ? 'fund' : r.holdingType === 'crypto' ? 'token' : 'company'
    const paidIn = fp ? fp.contributed : r.invested ?? r.cost
    const dist = fp ? fp.distributed : r.distributions ?? 0
    return {
      company_id: r.companyId!, name: r.name, kind,
      commitment: fp ? fp.commitment : null,
      paid_in_itd: r2(paidIn),
      calls_quarter: r2(qEvents.filter((e: any) => e.kind === 'call').reduce((s: number, e: any) => s + Number(e.amount), 0)),
      distributions_quarter: r2(qEvents.filter((e: any) => e.kind === 'distribution').reduce((s: number, e: any) => s + Number(e.amount), 0)),
      distributions_itd: r2(dist),
      value: r2(r.fairValue),
      cost: r2(r.cost),
      mark_date: v?.markDate ?? null,
      valuation_status: v?.status ?? 'mark_only',
      multiple: paidIn > 0 ? r2((r.fairValue + dist) / paidIn * 100) / 100 : null,
      as_of: quarterEnd,
      source: kind === 'fund' ? 'Fund register (value at the mark plus cash flows to the quarter end)' : 'Schedule of investments',
    }
  })

  return done({ checks, holdings: marks.holdings, inputs, vehicleFigures, holdingFigures })
}

/** Run, keep the run, and freeze the figure set when nothing is open. */
export async function runReconciliation(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, vehicle: { id: string; name: string }, req: RunRequest,
): Promise<Outcome<StoredReconciliation & { figureSet: { id: string; hash: string; frozenAt: string } | null }>> {
  // The watermark is read first: a change written while the run reads is then after it, and makes
  // the run out of date rather than slipping in unseen.
  const watermark = await latestFigureChange(admin, ctx.fundId, vehicle, req.quarterEnd).catch(() => null)
  const r = await reconcile(admin, ctx, vehicle, req)
  if (!r.ok) return r
  const { checks, holdings, inputs } = r.value
  const summary = summarize(checks)
  const { data, error } = await (admin as any).from('letter_reconciliations').insert({
    fund_id: ctx.fundId, vehicle_id: vehicle.id, quarter_end: req.quarterEnd, status: summary.status,
    checks, holdings, summary, inputs, watermark, run_by: ctx.userId,
  }).select('id, run_at').single()
  if (error) return dbFail(error, 'letter-reconciliation-save')
  const stored: StoredReconciliation = {
    id: data.id, vehicle, quarterEnd: req.quarterEnd, status: summary.status, checks, holdings, summary, inputs,
    watermark, runAt: data.run_at, runBy: ctx.userId,
  }
  let figureSet: { id: string; hash: string; frozenAt: string } | null = null
  if (summary.status === 'passed') {
    const frozen = await freezeFigureSet(admin, ctx, vehicle, req.quarterEnd, {
      reconciliationId: data.id, watermark, vehicle: r.value.vehicleFigures, holdings: r.value.holdingFigures,
    })
    if (!frozen.ok) return frozen
    figureSet = frozen.value
  } else {
    const current = await latestFigureSet(admin, ctx.fundId, vehicle.id, req.quarterEnd)
    figureSet = current ? { id: current.id, hash: current.hash, frozenAt: current.frozenAt } : null
  }
  return done({ ...stored, figureSet })
}

export function toStored(row: any, vehicle: { id: string; name: string }): StoredReconciliation {
  return {
    id: row.id, vehicle, quarterEnd: String(row.quarter_end), status: row.status, checks: row.checks ?? [], holdings: row.holdings ?? [],
    summary: row.summary ?? summarize(row.checks ?? []), inputs: row.inputs ?? {}, watermark: row.watermark ?? null, runAt: row.run_at, runBy: row.run_by ?? null,
  }
}

/** The vehicle's latest run for the quarter, or null. */
export async function latestReconciliation(
  admin: SupabaseClient, fundId: string, vehicle: { id: string; name: string }, quarterEnd: string,
): Promise<StoredReconciliation | null> {
  const { data, error } = await (admin as any).from('letter_reconciliations').select('*')
    .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).eq('quarter_end', quarterEnd)
    .order('run_at', { ascending: false }).limit(1)
  if (error || !data?.[0]) return null
  return toStored(data[0], vehicle)
}

/**
 * Explain one break: a person's note, kept by check key with the difference it explains, so it
 * carries to later runs while the difference is unchanged. Applied to the latest run at once (the
 * run's status passes when nothing is left open, and the figure set is frozen then).
 */
export async function explainBreak(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, vehicle: { id: string; name: string },
  input: { quarterEnd: string; checkKey: unknown; note: unknown },
): Promise<Outcome<{ reconciliation: StoredReconciliation; figureSet: { id: string; hash: string; frozenAt: string } | null }>> {
  const bad = checkQuarterEnd(input.quarterEnd)
  if (bad) return fail(400, bad)
  const key = typeof input.checkKey === 'string' ? input.checkKey.trim() : ''
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 2000) : ''
  if (!key) return fail(400, 'check_key is required: the key of the open break, from letter_reconciliation.')
  if (!note) return fail(400, 'note is required: say why the difference is right or what will fix it.')
  const latest = await latestReconciliation(admin, ctx.fundId, vehicle, input.quarterEnd)
  if (!latest) return fail(404, 'No reconciliation for this vehicle and quarter yet. Run letter_reconciliation first.')
  const target = latest.checks.find(c => c.key === key)
  if (!target) return fail(404, `No check "${key}" in the latest reconciliation.`)
  if (target.status !== 'open' && target.status !== 'explained') return fail(409, `"${target.subject ?? target.label}" is ${target.status}: there is nothing to explain.`)
  const at = new Date().toISOString()
  const { error } = await (admin as any).from('letter_reconciliation_explanations').upsert({
    fund_id: ctx.fundId, vehicle_id: vehicle.id, quarter_end: input.quarterEnd, check_key: key,
    difference: target.difference, note, explained_by: ctx.userId, explained_at: at,
  }, { onConflict: 'fund_id,vehicle_id,quarter_end,check_key' })
  if (error) return dbFail(error, 'letter-reconciliation-explain')
  const checks = applyExplanations(latest.checks.map(c => (c.key === key ? { ...c, status: 'open' as const, explanation: undefined } : c)), [
    { checkKey: key, difference: target.difference, note, by: ctx.userId, at },
  ])
  const summary = summarize(checks)
  const { error: upError } = await (admin as any).from('letter_reconciliations')
    .update({ checks, summary, status: summary.status }).eq('id', latest.id).eq('fund_id', ctx.fundId)
  if (upError) return dbFail(upError, 'letter-reconciliation-explain-apply')
  let figureSet: { id: string; hash: string; frozenAt: string } | null = null
  if (summary.status === 'passed') {
    // The figures are re-read now, so the set holds what the books say at the moment it is frozen.
    const fresh = await reconcile(admin, ctx, vehicle, { quarterEnd: input.quarterEnd })
    if (fresh.ok) {
      const frozen = await freezeFigureSet(admin, ctx, vehicle, input.quarterEnd, {
        reconciliationId: latest.id, watermark: latest.watermark, vehicle: fresh.value.vehicleFigures, holdings: fresh.value.holdingFigures,
      })
      if (frozen.ok) figureSet = frozen.value
    }
  }
  return done({ reconciliation: { ...latest, checks, summary, status: summary.status }, figureSet })
}

/** Two names for one holding: case, punctuation and a trailing legal form ("Inc.", "LLC") aside. */
export function sameHolding(a: string, b: string): boolean {
  const norm = (x: string) => x.toLowerCase().replace(/[.,'’]/g, ' ')
    .replace(/\b(inc|incorporated|llc|l\.?p|lp|ltd|limited|corp|corporation|co|company|plc|gmbh)\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
  const na = norm(a)
  return !!na && na === norm(b)
}

/**
 * The administrator's cash and investments at the quarter end, pulled with the member's own
 * connection for a vehicle that reports an administrator's figures through a built-in pull.
 * Nothing when the vehicle has none; the error, for the run's inputs, when the pull failed.
 */
async function pulledAdministrator(
  admin: SupabaseClient, fundId: string, userId: string, vehicleId: string, quarterEnd: string,
): Promise<{ figures?: AdministratorFigures; error?: string }> {
  const source = await loadVehicleRecordSource(admin, fundId, vehicleId)
  if (source.recordSource !== 'admin' || !source.provider || !source.fundRef) return {}
  const pulled = await pullReferenceFromAdmin(admin, userId, source.provider, source.fundRef, quarterEnd).catch((e: Error) => ({ ok: false as const, error: e.message }))
  if (!pulled.ok) return { error: pulled.error }
  const r = pulled.reference
  return {
    figures: {
      as_of: r.as_of, source: r.source, cash: r.cash, investments_cost: r.investments_cost, investments_value: r.investments_value,
      holdings: r.holdings,
    } as AdministratorFigures,
  }
}
