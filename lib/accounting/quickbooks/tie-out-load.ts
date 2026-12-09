// Our trial balance against an outside ledger's, at one date, for one vehicle: the loading around
// compareTrialBalance (tie-out.ts). The tie-out route (app/api/accounting/quickbooks/tie-out) and the
// letter reconciliation (lib/letter-reconciliation) both read through here.
//
// Includes DRAFT entries deliberately, as the route always has: imported entries are drafts until
// reviewed and posted, and a posted-only trial balance reads zero through a migration. Callers that
// need posted figures report the unposted imports themselves.

import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllRows } from '@/lib/accounting/load'
import { trialBalance } from '@/lib/accounting/statements'
import { compareTrialBalance, type QbTrialBalanceRow } from './tie-out'
import type { Account, Posting } from '@/lib/accounting/types'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import type { JournalSource } from './sources'

export async function loadTieOut(
  admin: SupabaseClient, fundId: string, vehicleId: string, asOf: string, theirs: QbTrialBalanceRow[], source: JournalSource = 'quickbooks',
) {
  // Paginated: a migrated vehicle can hold far more than the PostgREST 1000-row default, and a
  // truncated ledger produces a tie-out that fails for the wrong reason.
  const [acctRows, entryRows, postingRows, mappingRows, taxEntryRows, taxPostingRows] = await Promise.all([
    fetchAllRows((f, t) => admin.from('chart_of_accounts' as any)
      .select('id, code, name, type, subtype, company_id, lp_entity_id')
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).order('id').range(f, t)),
    fetchAllRows((f, t) => admin.from('journal_entries' as any)
      .select('id, status, entry_date, source_type, memo')
      .eq('book', ACTUAL_BOOK)
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
      .in('status', ['posted', 'draft'])
      .lte('entry_date', asOf).order('id').range(f, t)),
    fetchAllRows((f, t) => admin.from('journal_postings' as any)
      .select('journal_entry_id, account_id, amount, currency')
      .eq('book', ACTUAL_BOOK)
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).order('id').range(f, t)),
    (admin as any).from('qb_account_mappings')
      .select('qb_account, account_code, excluded')
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('source', source),
    fetchAllRows((f, t) => admin.from('journal_entries' as any)
      .select('id')
      .eq('book', 'tax').eq('source_type', source)
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
      .in('status', ['posted', 'draft'])
      .lte('entry_date', asOf).order('id').range(f, t)),
    fetchAllRows((f, t) => admin.from('journal_postings' as any)
      .select('journal_entry_id, account_id, amount, currency')
      .eq('book', 'tax')
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).order('id').range(f, t)),
  ])
  if ((mappingRows as any)?.error) throw new Error((mappingRows as any).error.message)

  const inWindow = new Set(((entryRows as any[]) ?? []).map(e => e.id))
  const accounts: Account[] = ((acctRows as any[]) ?? []).map(a => ({
    id: a.id, fundId, code: a.code, name: a.name,
    type: a.type, subtype: a.subtype, lpEntityId: a.lp_entity_id, companyId: a.company_id ?? null,
  }))
  const postings: Posting[] = ((postingRows as any[]) ?? [])
    .filter(p => inWindow.has(p.journal_entry_id))
    .map(p => ({ accountId: p.account_id, amount: Number(p.amount), currency: p.currency }))

  const mapping = new Map<string, string>()
  const excluded = new Set<string>()
  for (const r of ((mappingRows as any)?.data ?? [])) {
    if (r.excluded) excluded.add(r.qb_account)
    else if (r.account_code) mapping.set(r.qb_account, r.account_code)
  }

  const pooledCapital = accounts.find(a => a.type === 'equity' && a.subtype === 'lp_capital' && !a.lpEntityId)
  const capitalRollups = new Map(accounts.filter(a => a.type === 'equity' && a.subtype === 'lp_capital' && a.lpEntityId && pooledCapital)
    .map(a => [a.code, pooledCapital!.code]))
  const ours = trialBalance(accounts, postings)
  const taxIds = new Set(((taxEntryRows as any[]) ?? []).map(e => e.id))
  const taxRouted = trialBalance(accounts, ((taxPostingRows as any[]) ?? [])
    .filter(p => taxIds.has(p.journal_entry_id))
    .map(p => ({ accountId: p.account_id, amount: Number(p.amount), currency: p.currency })))
  const result = compareTrialBalance(ours, theirs, mapping, capitalRollups, taxRouted)
  const sourceEntryIds = new Set((entryRows as any[]).filter(e => e.source_type === source).map(e => e.id))
  const sourcePostings = (postingRows as any[]).filter(p => sourceEntryIds.has(p.journal_entry_id))
    .map(p => ({ accountId: p.account_id, amount: Number(p.amount), currency: p.currency }))
  const sourceOnly = compareTrialBalance(trialBalance(accounts, sourcePostings), theirs, mapping, capitalRollups, taxRouted)
  const cashIds = new Set(accounts.filter(a => a.code === '1000' || a.subtype === 'cash').map(a => a.id))
  const openingEntries = (entryRows as any[]).filter(e => e.source_type === 'opening_balance').map(e => ({
    id: e.id, date: e.entry_date, memo: e.memo, status: e.status,
    cash: Math.round((postingRows as any[]).filter(p => p.journal_entry_id === e.id && cashIds.has(p.account_id))
      .reduce((sum, p) => sum + Number(p.amount), 0) * 100) / 100,
  }))

  return {
    ...result,
    taxRoutedEntryCount: taxIds.size,
    sourceOnly: { ties: sourceOnly.ties, differenceCount: sourceOnly.lines.length },
    openingEntries,
    unmappedAccounts: theirs.filter(r => !mapping.has(r.account)).map(r => r.account),
    /** Outside accounts neither mapped nor excluded on purpose, with their balances. */
    unmappedBalances: theirs.filter(r => !mapping.has(r.account) && !excluded.has(r.account))
      .map(r => ({ account: r.account, balance: Math.round((r.debit - r.credit) * 100) / 100 })),
    accountsCompared: new Set(Array.from(mapping.values())).size,
  }
}
