import { auditReason } from '@/lib/audit/events'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// accounting domain (lib/access/route-domains.ts). The middleware has already checked the caller's
// grant for this route + method; these resolve identity and keep the demo out of writes.
import { assertWriteAccess, assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { accountIdByCode } from '@/lib/accounting/persist'
import { RECEIVABLE_CODE, DISTRIBUTION_PAYABLE_CODE } from '@/lib/accounting/chart'
import { loadEntityNames } from '@/lib/accounting/load'
import { dbError } from '@/lib/api-error'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { postExistingEntryWithAllocation } from '@/lib/accounting/continuous-allocation'
import { underReview, reviewKind } from '@/lib/accounting/bank-review'
import { loadOwnedCashEntries, ownedCandidates } from '@/lib/accounting/investment-bank-match'
import { bankEscrowPostings, guardBankEntries, ignoreBankTransaction, postBankTransaction, restoreBankTransaction, setBankTransactionAccount, unpostBankTransaction } from '@/lib/accounting/bank-actions'
import { loadMayTouchInvestments, NEEDS_INVESTMENTS_WRITE } from '@/lib/accounting/investment-access'
import { loadQuickBooksCashEntries, quickBooksCandidates, quickBooksAlreadyClaimed, readAll } from '@/lib/accounting/bank-quickbooks-match'

// GET — list a vehicle's staged bank transactions.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  const vehicleId = await vehicleIdByName(admin, gate.fundId, group)

  const { data, error } = await admin
    .from('bank_transactions' as any)
    .select('id, txn_date, amount, description, counterparty, status, suggested_account_code, journal_entry_id, raw')
    .eq('fund_id', gate.fundId)
    .eq('vehicle_id', vehicleId)
    .order('txn_date', { ascending: false })
    .limit(1000)
  if (error) return dbError(error, 'bank-transactions')

  // What the row's ENTRY actually posts to, derived rather than remembered.
  //
  // `bank_transactions.suggested_account_code` is a denormalized copy written by the
  // categorizer and the booking paths. Editing the entry in the journal modal changes the
  // postings and never touches that column, so the bank page went on showing the old account —
  // an entry re-pointed to a partner still read "Partners' capital — LP (unallocated)". The
  // ledger is the truth; the column is only a hint for the categorizer.
  //
  // Also derived here: the partner a settlement belongs to (a row posting to 1300/2300 names an
  // obligation, not a person), and whether the entry SPLITS across several accounts — which is
  // why re-pointing it is refused.
  const rows = (data as any[]) ?? []
  // Rows held for a person: a possible QuickBooks duplicate, or one of several posted investment
  // entries (lib/accounting/bank-review.ts). Candidates are recomputed here rather than stored, so
  // they never go stale.
  const pending = rows.filter(r => r.status === 'unmatched' && underReview(r.raw))
  const duplicateCandidates = new Map<string, unknown[]>()
  if (pending.length && vehicleId) {
    try {
      const codes = await accountIdByCode(admin, gate.fundId, group)
      const cashId = codes.get('1000')
      const dates = pending.map(t => t.txn_date)
      const [qbEntries, ownedEntries, linked] = await Promise.all([
        cashId ? loadQuickBooksCashEntries(admin, gate.fundId, vehicleId, cashId, dates) : [],
        cashId ? loadOwnedCashEntries(admin, gate.fundId, vehicleId, cashId, dates) : [],
        readAll<any>((from, to) => admin.from('bank_transactions' as any).select('journal_entry_id, raw')
          .eq('fund_id', gate.fundId).eq('vehicle_id', vehicleId).not('journal_entry_id', 'is', null).order('id').range(from, to)),
      ])
      const linkedIds = new Set(linked.map(r => r.journal_entry_id as string))
      for (const t of pending) {
        const row = { date: t.txn_date, amount: Number(t.amount), description: t.description ?? '' }
        duplicateCandidates.set(t.id, reviewKind(t.raw) === 'investment'
          ? ownedCandidates(row, ownedEntries, new Set()).map(e => ({ ...e, claimed: linkedIds.has(e.id) }))
          : quickBooksCandidates(row, qbEntries).map(e => ({ ...e, claimed: quickBooksAlreadyClaimed(e, linked) })))
      }
    } catch (e) { return NextResponse.json({ error: `Could not check suggested matches: ${(e as Error).message}` }, { status: 500 }) }
  }
  const entryIds = Array.from(new Set(rows.map(r => r.journal_entry_id).filter(Boolean)))

  const partnerByEntry = new Map<string, string>()
  const acctByEntry = new Map<string, { code: string; name: string } | 'split'>()

  if (entryIds.length > 0) {
    const { data: chart } = await admin
      .from('chart_of_accounts' as any)
      .select('id, code, name')
      .eq('fund_id', gate.fundId).eq('vehicle_id', vehicleId)
    const acctById = new Map(((chart as any[]) ?? []).map(a => [a.id as string, { code: a.code as string, name: a.name as string }]))
    const codes = await accountIdByCode(admin, gate.fundId, group)
    const cashId = codes.get('1000')
    const settleIds = new Set([codes.get(RECEIVABLE_CODE), codes.get(DISTRIBUTION_PAYABLE_CODE)].filter(Boolean) as string[])

    const { data: postings } = await admin
      .from('journal_postings' as any)
      .select('journal_entry_id, account_id, lp_entity_id')
      .eq('book', ACTUAL_BOOK)
      .eq('fund_id', gate.fundId)
      .in('journal_entry_id', entryIds)

    const nonCashByEntry = new Map<string, Set<string>>()
    for (const p of ((postings as any[]) ?? [])) {
      if (p.lp_entity_id && settleIds.has(p.account_id)) partnerByEntry.set(p.journal_entry_id, p.lp_entity_id)
      if (p.account_id === cashId) continue
      const set = nonCashByEntry.get(p.journal_entry_id) ?? new Set<string>()
      set.add(p.account_id)
      nonCashByEntry.set(p.journal_entry_id, set)
    }
    for (const [entryId, accts] of Array.from(nonCashByEntry.entries())) {
      if (accts.size !== 1) { acctByEntry.set(entryId, 'split'); continue }
      const found = acctById.get(Array.from(accts)[0])
      if (found) acctByEntry.set(entryId, found)
    }
  }
  const names = partnerByEntry.size > 0 ? await loadEntityNames(admin, gate.fundId, group) : new Map<string, string>()

  return NextResponse.json(rows.map(r => {
    const lpEntityId = r.journal_entry_id ? partnerByEntry.get(r.journal_entry_id) ?? null : null
    const acct = r.journal_entry_id ? acctByEntry.get(r.journal_entry_id) : undefined
    const split = acct === 'split'
    return {
      ...r,
      raw: undefined,
      import_differences: r.raw?.importDifferences ?? [],
      quickbooks_linked: reviewKind(r.raw) === 'quickbooks' && !!r.journal_entry_id,
      investment_linked: reviewKind(r.raw) === 'investment' && !!r.journal_entry_id,
      review_kind: reviewKind(r.raw),
      duplicate_review: underReview(r.raw) && r.status === 'unmatched',
      duplicate_candidates: duplicateCandidates.get(r.id) ?? [],
      // What to SHOW. Falls back to the stored hint only when there is no entry to read.
      entry_account_code: split ? null : acct?.code ?? null,
      entry_account_name: split ? null : acct?.name ?? null,
      entry_is_split: split,
      settled_lp_entity_id: lpEntityId,
      settled_lp_name: lpEntityId ? names.get(lpEntityId) ?? null : null,
      // Who chose the account and why — so a weak guess can be told apart from a firm one.
      categorization: r.raw?.categorization ?? null,
    }
  }))
}

// POST — act on a staged transaction.
// { action: 'post' | 'ignore' | 'setAccount' | 'unpost', id, accountCode?, group? }
// or bulk: { action: 'postMany', ids: string[], group? }
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const { action, id, ids, accountCode, group: bodyGroup, reason: rawReason } = await req.json().catch(() => ({}))
  const reason = auditReason(rawReason)
  const group = await resolveGroupOr400(admin, gate, bodyGroup ?? req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  const vehicleId = await vehicleIdByName(admin, gate.fundId, group)

  // The entry-state and escrow guards live in lib/accounting/bank-actions.ts, shared with the
  // agent's bank tools.
  const escrowPostings = (entryIds: string[]) => bankEscrowPostings(admin, gate.fundId, group as string, entryIds)
  const guardEntry = (entryIds: string[], allowed: ('draft' | 'posted')[]) => guardBankEntries(admin, gate.fundId, group as string, entryIds, allowed)

  // Bulk post: flip a set of drafted transactions (and their draft entries) to
  // posted in one call.
  if (action === 'postMany') {
    const list = (Array.isArray(ids) ? ids : []).filter(Boolean)
    if (list.length === 0) return NextResponse.json({ error: 'ids (array) is required for postMany' }, { status: 400 })
    const { data: rows } = await admin
      .from('bank_transactions' as any)
      .select('id, journal_entry_id')
      .eq('fund_id', gate.fundId)
      .eq('vehicle_id', vehicleId)
      .in('id', list)
      .eq('status', 'drafted')
    const txnIds = ((rows as any[]) ?? []).map(r => r.id)
    const entryIds = ((rows as any[]) ?? []).map(r => r.journal_entry_id).filter(Boolean)

    const problem = await guardEntry(entryIds, ['draft']) ?? await escrowPostings(entryIds)
    if (problem) return NextResponse.json({ error: problem }, { status: 400 })

    // Posting a reversal draft deletes the transactions that owned the entry it reverses; say which,
    // and say when that part failed (the reversal still posted).
    const released = { removedTransactions: [] as unknown[], unlinkedRegisterRows: [] as string[], warnings: [] as string[] }
    if (entryIds.length) {
      // Posting adopts investment lines, or releases a reversed entry's transactions: both need
      // investments write as well (lib/accounting/investment-access.ts).
      const investments = await loadMayTouchInvestments(admin, gate, user.id)
      for (const entryId of entryIds) {
        const result = await postExistingEntryWithAllocation(admin, gate.fundId, group, user.id, entryId, { investments })
        if ('error' in result) return NextResponse.json({ error: result.error, ...released }, { status: result.error === NEEDS_INVESTMENTS_WRITE ? 403 : 400 })
        released.removedTransactions.push(...(result.removedTransactions ?? []))
        released.unlinkedRegisterRows.push(...(result.unlinkedRegisterRows ?? []))
        if (result.warning) released.warnings.push(result.warning)
      }
    }
    if (txnIds.length) await admin.from('bank_transactions' as any).update({ status: 'reconciled' }).in('id', txnIds).eq('fund_id', gate.fundId)
    return NextResponse.json({ ok: true, posted: txnIds.length, ...released })
  }

  if (!id || !['post', 'ignore', 'setAccount', 'unpost', 'restore'].includes(action)) {
    return NextResponse.json({ error: 'action (post|ignore|setAccount|unpost|restore) and id are required' }, { status: 400 })
  }

  // Re-pointing and posting one row: lib/accounting/bank-actions.ts, shared with the agent's
  // set_bank_transaction_account and post_bank_transaction tools.
  if (action === 'setAccount') {
    const result = await setBankTransactionAccount(admin, gate.fundId, group, id, accountCode)
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result)
  }
  if (action === 'post') {
    const investments = await loadMayTouchInvestments(admin, gate, user.id)
    const result = await postBankTransaction(admin, gate.fundId, group, user.id, id, { investments })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status as number })
    return NextResponse.json(result)
  }

  // Unpost, Restore and Ignore: lib/accounting/bank-actions.ts, shared with the agent's
  // unpost_bank_transaction, restore_bank_transaction and ignore_bank_transaction tools. Each
  // refuses an entry in a closed period and leaves an investment's entry as it is; unposting, and
  // ignoring a posted row (which voids its entry), need a reason for the audit trail.
  const result = action === 'unpost'
    ? await unpostBankTransaction(admin, gate.fundId, group, user.id, id, reason, gate.role)
    : action === 'restore'
      ? await restoreBankTransaction(admin, gate.fundId, group, id)
      : await ignoreBankTransaction(admin, gate.fundId, group, user.id, id, { reason })
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}
