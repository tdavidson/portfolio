// Agent tool registry — merges the pure manifest (name/description/scope/schema)
// with server-side handlers. Both the MCP endpoint and the REST agent endpoint
// dispatch through this list, so the tool surface is identical however an agent
// connects. Client code that only needs the metadata imports the manifest.

import { loadHoldingLines, loadStablecoinAllocations, balanceSheetAllocations } from '@/lib/crypto-wallets/presentation'
import { feeSchedulePeriods, saveFeeSchedule } from './fee-schedule'
import { listFeePeriods, runFeePeriodAction } from './fee-periods'
import { listRecurringEntries, previewRecurring, runRecurringAction } from './recurring-entries'
import type { SupabaseClient } from '@supabase/supabase-js'
import { AGENT_TOOL_MANIFEST, type AgentToolMeta } from './agent-tools-manifest'
import type { Domain } from '@/lib/access/domains'
import { hasAccess, type AccessContext } from '@/lib/access/effective'
import { changeEntryState } from './journal-state'
import { editDraftEntry } from './journal-edit'
import { carryRecipientIds, combineCarryRecipients, seesIndividualCarry } from '@/lib/access/carry-visibility'
import type { FeatureKey } from '@/lib/types/features'
import { loadPostedLedger, loadEntityNames, loadOwnership, fetchAllRows } from './load'
import { accountIdByCode, duplicateRefMessage, liveEntryByRef, persistEntry } from './persist'
import { listVendors } from './vendors'
import { isProposer, listProposals, markProposed, proposerChangeProblem } from './proposals'
import { vehicleIdByName } from './vehicle-id'
import { computeCapitalAccounts, totalNav } from './capital-account'
import { trialBalance, balanceSheet, incomeStatement } from './statements'
import { vehicleKindByName } from './vehicle-domain'
import { closesToOwnerEquity, equityLabel } from './vocab'
import { changesInMembersCapital } from './members-capital'
import { isManagementCompany } from '@/lib/vehicle-kinds'
import { reconcileCapital, type AdminCapitalAccount } from './reconcile'
import { runWaterfall } from './waterfall'
import { allocationSourceRef, buildAllocationEntry, type AllocationBody } from './allocation-actions'
import { importBankTransactions } from './bank-import'
import { normalizeQbTransactions, parseQbJournal } from './quickbooks/parse-journal'
import { importQbJournal, proposeQbAccounts, saveQbMappings } from './quickbooks/import-journal'
import { journalSource } from './quickbooks/sources'
import { addChartAccount } from './chart-add'
import { addPartner, parseAddPartnerInput } from './add-partner'
import { ignoreBankTransaction, postBankTransaction, restoreBankTransaction, setBankTransactionAccount, unpostBankTransaction } from './bank-actions'
import { auditReason } from '@/lib/audit/events'
import { mayTouchInvestments } from './investment-access'
import { runCategorization } from './categorize-run'
import { bookCapitalCallFromInflow, bookDistributionFromOutflow, capitalCallCandidates, linkInflowToEntry } from './bank-match'
import { autoMatchOpenCapital } from './bank-auto-match-run'
import { loadSettlements } from './capital-calls'
import { loadSettlementReviews, reviewCapitalSettlement } from './settlement-reviews'
import { loadK1Dependencies } from '@/lib/tax/year-close'
import { markReceivedK1 } from '@/lib/tax/mark-received-k1'
import { postTaxAdjustments } from './book-tax-run'
import { auditTaxRun, missingAccountsMessage } from './tax-run-audit'
import { unwrap } from '@/lib/service-outcome'
import { exportLedgerTextPage, postLedgerText } from './text-ledger-run'
import { listPeriods } from './periods'
import { closeBudgetWithin, closeThrough, loadCloseEntries, nextCloseStart, previewCloseThrough } from './close'
import { createSuggestedDrafts, loadCloseEntrySuggestions } from './close-suggestions'
import { reallocateVehicle } from './reallocate'
import { cashTransferEntryIds, openingCashBefore, summarizeBankRec, type BankTxnState } from './bank'
import { accountBalances } from './ledger'
import type { SupabaseClient as _Sb } from '@supabase/supabase-js'
import type { JournalEntry, Posting } from './types'
import { PORTFOLIO_TOOL_MANIFEST } from '@/lib/agent/portfolio-tools-manifest'
import { PORTFOLIO_HANDLERS } from '@/lib/agent/portfolio-tools'
import { HOLDING_TOOL_MANIFEST } from '@/lib/agent/holding-tools-manifest'
import { HOLDING_HANDLERS } from '@/lib/agent/holding-tools'
import { VALUATION_TOOL_MANIFEST } from '@/lib/agent/valuation-tools-manifest'
import { VALUATION_HANDLERS } from '@/lib/agent/valuation-tools'
import { DILIGENCE_TOOL_MANIFEST } from '@/lib/agent/diligence-tools-manifest'
import { DILIGENCE_HANDLERS } from '@/lib/agent/diligence-tools'
import { DEALS_TOOL_MANIFEST } from '@/lib/agent/deals-tools-manifest'
import { DEALS_HANDLERS } from '@/lib/agent/deals-tools'
import { LP_TOOL_MANIFEST } from '@/lib/agent/lp-tools-manifest'
import { LP_HANDLERS } from '@/lib/agent/lp-tools'
import { LP_RECORD_HANDLERS } from '@/lib/agent/lp-record-tools'
import { DOCUMENT_TOOL_MANIFEST } from '@/lib/agent/document-tools-manifest'
import { DOCUMENT_HANDLERS } from '@/lib/agent/document-tools'
import { CONSTRUCTION_TOOL_MANIFEST } from '@/lib/agent/construction-tools-manifest'
import { CONSTRUCTION_HANDLERS } from '@/lib/agent/construction-tools'
import { FORECAST_TOOL_MANIFEST } from '@/lib/agent/forecast-tools-manifest'
import { FORECAST_HANDLERS } from '@/lib/agent/forecast-tools'
import { SETUP_TOOL_MANIFEST } from '@/lib/agent/setup-tools-manifest'
import { SETUP_HANDLERS } from '@/lib/agent/setup-tools'
import { FUND_CONNECTION_TOOL_MANIFEST } from '@/lib/agent/fund-connection-tools-manifest'
import { FUND_CONNECTION_HANDLERS } from '@/lib/agent/fund-connection-tools'
import { LP_PORTAL_TOOL_MANIFEST } from '@/lib/agent/lp-portal-tools-manifest'
import { LP_PORTAL_HANDLERS } from '@/lib/agent/lp-portal-tools'
import { REPORT_TOOL_MANIFEST } from '@/lib/agent/report-tools-manifest'
import { REPORT_HANDLERS } from '@/lib/agent/report-tools'
import { LETTER_TOOL_MANIFEST } from '@/lib/agent/letter-tools-manifest'
import { LETTER_HANDLERS } from '@/lib/agent/letter-tools'
import { MEMO_TOOL_MANIFEST } from '@/lib/agent/memo-tools-manifest'
import { MEMO_HANDLERS } from '@/lib/agent/memo-tools'
import { QUERY_TOOL_MANIFEST } from '@/lib/agent/query-tools-manifest'
import { QUERY_HANDLERS } from '@/lib/agent/query-tools'
import { ENTITY_OPERATIONS_TOOL_MANIFEST, OPERATIONS_TOOL_MANIFEST } from '@/lib/agent/operations-tools-manifest'
import { OPERATIONS_HANDLERS } from '@/lib/agent/operations-tools'
import { ASKS_TOOL_MANIFEST } from '@/lib/agent/asks-tools-manifest'
import { MONITORING_TOOL_MANIFEST } from '@/lib/agent/monitoring-tools-manifest'
import { MONITORING_HANDLERS } from '@/lib/agent/monitoring-tools'
import { ASKS_HANDLERS } from '@/lib/agent/asks-tools'
import { DESTRUCTIVE_LEDGER_TOOL_MANIFEST, DESTRUCTIVE_TOOL_MANIFEST } from '@/lib/agent/destructive-tools-manifest'
import { DESTRUCTIVE_HANDLERS } from '@/lib/agent/destructive-tools'

import { UPLOAD_TOOL_MANIFEST } from '@/lib/agent/upload-tools-manifest'
import { COMPANY_DOCUMENT_TOOL_MANIFEST } from '@/lib/agent/company-document-tools-manifest'
import { COMPANY_DOCUMENT_HANDLERS } from '@/lib/agent/company-document-tools'
import { NEWS_TOOL_MANIFEST } from '@/lib/agent/news-tools-manifest'
import { NEWS_HANDLERS } from '@/lib/agent/news-tools'
import { DIGEST_TOOL_MANIFEST } from '@/lib/agent/digest-tools-manifest'
import { DIGEST_HANDLERS } from '@/lib/agent/digest-tools'
import { UPLOAD_HANDLERS } from '@/lib/agent/upload-tools'
import { SERVER_AI_TOOL_MANIFEST } from '@/lib/agent/server-ai-tools-manifest'
import { SERVER_AI_HANDLERS } from '@/lib/agent/server-ai-tools'
import { reopenClosedPeriods } from './reopen'
import { resolveVehicle } from './vehicle-resolver'
import { assertEntityWrite, resolveVehicleWithAccess } from './http-vehicle'
import { ACTUAL_BOOK, type LedgerBook } from './books'
import { readBulkScope, runBulkDraftAction } from './journal-bulk'
import { addEntityDocument, entityDocumentUploadUrl, listEntityDocuments } from '@/lib/entity-documents/agent'
import { RECEIPT_TOOL_MANIFEST } from '@/lib/agent/receipt-tools-manifest'
import { RECEIPT_HANDLERS } from '@/lib/agent/receipt-tools'
import { WATERFALL_TERMS_TOOL_MANIFEST } from '@/lib/agent/waterfall-terms-tools-manifest'
import { WATERFALL_TERMS_HANDLERS } from '@/lib/agent/waterfall-terms-tools'
import { GP_LINK_TOOL_MANIFEST } from '@/lib/agent/gp-link-tools-manifest'
import { GP_LINK_HANDLERS } from '@/lib/agent/gp-link-tools'
import { TAX_TOOL_MANIFEST } from '@/lib/agent/tax-tools-manifest'
import { TAX_HANDLERS } from '@/lib/agent/tax-tools'
import { LP_RELATIONS_TOOL_MANIFEST } from '@/lib/agent/lp-relations-tools-manifest'
import { LP_RELATIONS_HANDLERS } from '@/lib/agent/lp-relations-tools'
import { GP_ECONOMICS_TOOL_MANIFEST } from '@/lib/agent/gp-economics-tools-manifest'
import { GP_ECONOMICS_HANDLERS } from '@/lib/agent/gp-economics-tools'
import { BOOKS_FUND_TOOL_MANIFEST, BOOKS_LEDGER_TOOL_MANIFEST } from '@/lib/agent/books-tools-manifest'
import { BOOKS_HANDLERS } from '@/lib/agent/books-tools'
import { FUND_OPS_TOOL_MANIFEST } from '@/lib/agent/fund-ops-tools-manifest'
import { FUND_OPS_HANDLERS } from '@/lib/agent/fund-ops-tools'
import { ALLOCATION_TERMS_TOOL_MANIFEST } from '@/lib/agent/allocation-terms-tools-manifest'
import { ALLOCATION_TERMS_HANDLERS } from '@/lib/agent/allocation-terms-tools'
import { RECYCLING_TOOL_MANIFEST } from '@/lib/agent/recycling-tools-manifest'
import { RECYCLING_HANDLERS } from '@/lib/agent/recycling-tools'
import { ILPA_TOOL_MANIFEST } from '@/lib/agent/ilpa-tools-manifest'
import { ILPA_HANDLERS } from '@/lib/agent/ilpa-tools'
import { CREDIT_FACILITY_TOOL_MANIFEST } from '@/lib/agent/credit-facility-tools-manifest'
import { CREDIT_FACILITY_HANDLERS } from '@/lib/agent/credit-facility-tools'
import { ADMIN_REPORTING_TOOL_MANIFEST } from '@/lib/agent/admin-reporting-tools-manifest'
import { ADMIN_REPORTING_HANDLERS } from '@/lib/agent/admin-reporting-tools'
import { STATEMENT_REVIEW_TOOL_MANIFEST } from '@/lib/agent/statement-review-tools-manifest'
import { STATEMENT_REVIEW_HANDLERS } from '@/lib/agent/statement-review-tools'
import { LETTER_RECONCILIATION_TOOL_MANIFEST } from '@/lib/agent/letter-reconciliation-tools-manifest'
import { LETTER_RECONCILIATION_HANDLERS } from '@/lib/agent/letter-reconciliation-tools'
import { CHECKLIST_TOOL_MANIFEST } from '@/lib/agent/checklist-tools-manifest'
import { CHECKLIST_HANDLERS } from '@/lib/agent/checklist-tools'
import { WALLET_TOOL_MANIFEST } from '@/lib/agent/wallet-tools-manifest'
import { MAILBOX_TOOL_MANIFEST } from '@/lib/agent/mailbox-tools-manifest'
import { MAILBOX_HANDLERS } from '@/lib/agent/mailbox-tools'
import { WALLET_HANDLERS } from '@/lib/agent/wallet-tools'
import { checklistAccessProblem } from '@/lib/checklists/types'
import { RECORD_TOOL_MANIFEST } from '@/lib/agent/record-tools-manifest'
import { RECORD_HANDLERS } from '@/lib/agent/record-tools'
import { canFileRecords, isRecordArea, readableAreas, recordAccessProblem } from '@/lib/records/areas'
import { authorizeToolUse, type ResolvedKey } from './api-keys'

export { resolveVehicle } from './vehicle-resolver'

export interface AgentToolContext {
  admin: SupabaseClient
  fundId: string
  /** The vehicle (portfolio_group) this call operates on. */
  portfolioGroup: string
  userId: string | null
  /**
   * The credential owner's live access. `authorizeToolUse` has already cleared the tool's own
   * domain — this is for handlers whose RESPONSE straddles domains and must trim it, exactly as a
   * route with a mixed payload does. Required, so a new tool can't quietly skip the question.
   */
  access: AccessContext
  /**
   * The deployment's public origin as the caller reached it, for tools that hand back a link
   * (lib/agent/report-links.ts). Absent = the configured site origin.
   */
  origin?: string
  /**
   * Epoch ms by which the request must be done, when the call runs inside an approved run
   * (lib/agent/run-action.ts). A close fits its months inside it rather than its own default budget.
   */
  deadline?: number
  /**
   * The door a direct call came through (lib/agent/dispatch.ts). Absent for a staged call applied on
   * approval, which only a chat assistant (MCP) stages.
   */
  channel?: 'mcp' | 'api'
  /**
   * The credential the call came in on, for tools that describe the connection itself (help's access topic):
   * a chat assistant signed in over OAuth, or a static API key, and whether it may change things.
   * Set by the dispatcher on direct calls; absent on a staged call applied on approval.
   */
  credential?: { kind: 'assistant' | 'key'; canWrite: boolean }
}

export type AgentToolHandler = (ctx: AgentToolContext, input: any) => Promise<any>
export interface AgentTool extends AgentToolMeta {
  handler: AgentToolHandler
}

/** `limit` (clamped to [1, max]) and the offset a `cursor` from a previous page names. */
function pageArgs(input: any, dflt: number, max: number): { limit: number; offset: number } {
  const limit = Math.min(Math.max(1, Math.floor(Number(input?.limit ?? dflt)) || dflt), max)
  const offset = Math.max(0, Math.floor(Number(input?.cursor ?? 0)) || 0)
  return { limit, offset }
}

/** An optional YYYY-MM-DD filter argument; anything else is refused rather than ignored. */
function dateArg(input: any, key: string): string | undefined {
  const v = input?.[key]
  if (v == null || v === '') return undefined
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new Error(`${key} must be an ISO date (YYYY-MM-DD)`)
  return String(v)
}

/** "1000 Cash" for each of the vehicle's account ids, so a listed entry reads without a chart lookup. */
async function accountNames(admin: SupabaseClient, fundId: string, group: string): Promise<Map<string, string>> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  const { data } = await admin.from('chart_of_accounts' as any).select('id, code, name').eq('fund_id', fundId).eq('vehicle_id', vehicleId)
  return new Map(((data as any[]) ?? []).map(a => [a.id as string, [a.code, a.name].filter(Boolean).join(' ')]))
}

/** One page of a list tool: the rows, whether more remain, and — when they do — the cursor and a
 *  note saying how to continue, so a partial list can never pass for the whole one. */
function pageResult<T>(rows: T[], offset: number, limit: number, total: number | null | undefined, tool: string, noun: string) {
  const hasMore = total != null ? offset + rows.length < total : rows.length === limit
  const nextCursor = hasMore ? String(offset + rows.length) : null
  return {
    rows,
    total: total ?? null,
    hasMore,
    nextCursor,
    ...(hasMore ? { note: `Showing ${noun} ${offset + 1}-${offset + rows.length}${total != null ? ` of ${total}` : ''}. Call ${tool} again with cursor "${nextCursor}" for more.` } : {}),
  }
}

const HANDLERS: Record<string, AgentToolHandler> = {
  list_accounts: async ({ admin, fundId, portfolioGroup }) => {
    const { accounts } = await loadPostedLedger(admin, fundId, portfolioGroup)
    return accounts.map(a => ({ code: a.code, name: a.name, type: a.type, subtype: a.subtype ?? null }))
  },

  list_entities: async ({ admin, fundId, portfolioGroup }) => {
    const [names, ownership] = await Promise.all([loadEntityNames(admin, fundId, portfolioGroup), loadOwnership(admin, fundId, portfolioGroup)])
    const commitment = new Map(ownership.map(o => [o.lpEntityId, o.commitment]))
    return Array.from(names.entries()).map(([lpEntityId, name]) => ({ lpEntityId, name, commitment: commitment.get(lpEntityId) ?? 0 }))
  },

  capital_accounts: async ({ admin, fundId, portfolioGroup, access }) => {
    const [{ capitalPostings }, names] = await Promise.all([loadPostedLedger(admin, fundId, portfolioGroup), loadEntityNames(admin, fundId, portfolioGroup)])
    const accounts = computeCapitalAccounts(capitalPostings)
    // Each LP's carried-interest line is the fund's carry and is shown. What each carry RECIPIENT
    // earns is GP economics: without that grant their accounts are folded into one combined row
    // (lib/access/carry-visibility.ts), so the rows still sum to NAV.
    const all = Array.from(accounts.entries()).map(([lpEntityId, account]) => ({ id: lpEntityId, name: names.get(lpEntityId) ?? lpEntityId, ...account }))
    const { rows } = seesIndividualCarry(access)
      ? { rows: all }
      : combineCarryRecipients(all, await carryRecipientIds(admin, fundId, portfolioGroup))
    return { rows: rows.map(({ id, ...r }) => ({ lpEntityId: id, ...r })), nav: totalNav(accounts) }
  },

  financial_statements: async ({ admin, fundId, portfolioGroup }, input) => {
    // `asOf` strikes every statement at that date: entries after it are left out, so the balances
    // are the books as they stood then. The income statement runs from inception to that date.
    const asOf = dateArg(input, 'asOf')
    const [{ accounts, postings, sourcedPostings }, kind, holdingLines, allocations] = await Promise.all([
      loadPostedLedger(admin, fundId, portfolioGroup, asOf),
      vehicleKindByName(admin, fundId, portfolioGroup),
      loadHoldingLines(admin, fundId).catch(() => ({})),
      loadStablecoinAllocations(admin, fundId, portfolioGroup).catch(() => []),
    ])
    return {
      trialBalance: trialBalance(accounts, postings),
      balanceSheet: balanceSheet(accounts, postings, { equityLabel: equityLabel(kind), itemizeEquity: closesToOwnerEquity(kind), holdingLines, stablecoinAllocations: balanceSheetAllocations(allocations, asOf) }),
      incomeStatement: incomeStatement(accounts, postings),
      // A management company's members have no statements of their own; this is each member's
      // capital roll-forward since inception (lib/accounting/members-capital.ts).
      ...(isManagementCompany(kind)
        ? { changesInMembersCapital: changesInMembersCapital(accounts, sourcedPostings, { start: null, end: asOf ?? null }) }
        : {}),
    }
  },

  // Newest first, one page per call. A bare array used to stop at `limit` with no sign there was
  // more, so an agent reading "the journal" could reason from the newest 100 entries alone.
  list_journal: async ({ admin, fundId, portfolioGroup }, input) => {
    const { limit, offset } = pageArgs(input, 100, 500)
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const book: LedgerBook = input?.book === 'tax' ? 'tax' : ACTUAL_BOOK
    // One entry by id, as the journal's entry view reads it.
    if (input?.entry_id) {
      const { data, error } = await admin.from('journal_entries' as any).select('*, journal_postings(*)')
        .eq('book', book).eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('id', String(input.entry_id)).maybeSingle()
      if (error) throw new Error(`The journal could not be read: ${error.message}`)
      if (!data) throw new Error(`No journal entry ${input.entry_id} on ${portfolioGroup}.`)
      return { entry: data }
    }
    const start = dateArg(input, 'start'), end = dateArg(input, 'end')
    // The journal page's filters (status, search, adjusting, tax book) go through the same search
    // the page uses (journal_search), so the two return the same entries.
    const filtered = input?.status !== undefined || input?.search || typeof input?.adjusting === 'boolean' || book !== ACTUAL_BOOK
    if (filtered) {
      const status = String(input?.status ?? '')
      const statuses = ['draft', 'posted', 'void'].includes(status) ? [status] : ['draft', 'posted']
      const { data, error } = await admin.rpc('journal_search' as any, {
        p_fund_id: fundId, p_vehicle_id: vehicleId,
        p_start: start ?? '1900-01-01', p_end: end ?? '2999-12-31',
        p_query: input?.search ? String(input.search) : null,
        p_statuses: statuses, p_limit: limit, p_offset: offset, p_book: book,
        p_adjusting: typeof input?.adjusting === 'boolean' ? input.adjusting : null,
      })
      if (error) throw new Error(`The journal could not be read: ${error.message}`)
      const page = (data ?? { entries: [], total: 0 }) as { entries?: any[]; total?: number }
      return pageResult(page.entries ?? [], offset, limit, page.total ?? null, 'list_journal', 'entries')
    }
    let q = admin.from('journal_entries' as any).select('*, journal_postings(*)', { count: 'exact' }).eq('book', ACTUAL_BOOK).eq('fund_id', fundId).eq('vehicle_id', vehicleId)
    if (start) q = q.gte('entry_date', start)
    if (end) q = q.lte('entry_date', end)
    const { data, error, count } = await q.order('entry_date', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1)
    if (error) throw new Error(`The journal could not be read: ${error.message}`)
    return pageResult((data as any[]) ?? [], offset, limit, count, 'list_journal', 'entries')
  },

  post_entry: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const codes = await accountIdByCode(admin, fundId, portfolioGroup)
    const postings: Posting[] = (input.postings ?? []).map((p: any) => {
      // BY CODE ONLY. A raw `accountId` used to be accepted and passed straight through, which
      // let a caller name an account from a DIFFERENT vehicle — the entry still balanced, but the
      // foreign leg was dropped from every statement built on this vehicle's chart. Resolving
      // from the code means the account can only ever be one this vehicle owns.
      // (persistEntry now re-checks this too; both belt and braces are cheap.)
      const accountId = codes.get(String(p.accountCode))
      if (!accountId) throw new Error(`Unknown account code ${p.accountCode} for ${portfolioGroup}`)
      return { accountId, amount: Number(p.amount), currency: p.currency ?? 'USD', lpEntityId: p.lpEntityId ?? null }
    })
    // Vendor, reference and adjusting flag, as the journal's entry form sets them.
    let vendorId: string | null = null
    if (input.vendor) {
      const ref = String(input.vendor).trim()
      const vendors = await listVendors(admin, fundId)
      const hit = vendors.find(v => v.id === ref) ?? vendors.find(v => v.name.toLowerCase() === ref.toLowerCase())
      if (!hit) throw new Error(`No vendor "${ref}". save_vendor adds one; vendors lists them.`)
      vendorId = hit.id
    }
    const reference = typeof input.reference === 'string' && input.reference.trim() ? input.reference.trim().slice(0, 80) : null
    const entry: JournalEntry = {
      fundId, entryDate: input.entryDate, memo: input.memo ?? null, sourceType: input.sourceType ?? 'manual', postings,
      reference, adjusting: input.adjusting === true, vendorId,
    }
    // A proposer's entry is always a draft, marked as theirs, for someone with write to post or reject.
    // That is the area level, lowered to their level in this entity (fund_member_vehicles.level).
    const vehicleId = access && userId ? await vehicleIdByName(admin, fundId, portfolioGroup) : null
    const proposing = !!access && !!userId && isProposer(access, vehicleId)
    const result = await persistEntry(admin, fundId, portfolioGroup, userId, entry, proposing || input.status === 'draft' ? 'draft' : 'posted')
    if ('error' in result) throw new Error(result.error)
    if (proposing) {
      const marked = await markProposed(admin, { fundId, vehicleId, entryId: result.entryId, userId: userId! })
      if (marked) throw new Error(marked.error)
      return {
        entryId: result.entryId, status: 'draft', proposed: true,
        next: 'Saved as a proposed draft. Nothing is on the books until someone with write access to fund accounting posts it; they can also edit or reject it.',
      }
    }
    return { entryId: result.entryId }
  },

  // The journal's Withdraw for a proposer: their own proposal, while it is a draft, on the same
  // checks as PATCH /api/accounting/journal { action: 'void' }.
  withdraw_proposal: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    if (!userId) throw new Error('This needs a person behind the credential.')
    const entryId = String(input?.entry_id ?? '')
    const problem = await proposerChangeProblem(admin, { fundId, entryId, userId })
    if (problem) throw new Error(problem)
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const out = await changeEntryState(admin, {
      fundId, role: access.role, userId, mayTouchInvestments: async () => false,
    }, portfolioGroup, vehicleId, { id: entryId, action: 'void', reason: 'Proposal withdrawn' })
    if (out.status >= 400) throw new Error(String(out.body.error ?? 'The proposal could not be withdrawn.'))
    return { entryId, withdrawn: true }
  },

  proposed_entries: async ({ admin, fundId, portfolioGroup }, input) => {
    const proposals = await listProposals(admin, {
      fundId, entities: [portfolioGroup], includeClosed: input?.includeClosed === true, limit: Number(input?.limit) || undefined,
    })
    return { proposals, count: proposals.length }
  },

  add_account: async ({ admin, fundId, portfolioGroup }, input) => {
    const result = await addChartAccount(admin, fundId, portfolioGroup, input ?? {})
    if ('error' in result) throw new Error(result.error)
    return result.account
  },

  add_partner: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    // No closingId: admission to a closing stays a decision for the UI.
    const parsed = parseAddPartnerInput({ name: input?.name, partnerClass: input?.partnerClass, commitment: input?.commitment })
    if ('error' in parsed) throw new Error(parsed.error)
    const result = await addPartner(admin, fundId, portfolioGroup, userId, parsed)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  allocation: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const built = await buildAllocationEntry(admin, fundId, portfolioGroup, input as AllocationBody)
    if ('error' in built) throw new Error(built.error)
    // IDEMPOTENT BY CONTENT. This tool used to post with no source_ref, so two chats asked for
    // the same carry reallocation booked it twice. The ref is derived from what the entry does
    // (action, date, lines), and a live entry already carrying it is refused by name — here, with
    // the friendlier message, and by the unique index if two posts race.
    const sourceRef = allocationSourceRef(String(input.action), built.entry)
    const entry: JournalEntry = { ...built.entry, sourceRef }
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const existing = vehicleId ? await liveEntryByRef(admin, fundId, vehicleId, sourceRef) : null
    if (input.post === false) return { preview: entry, ...(existing ? { alreadyBooked: existing } : {}) }
    if (existing) throw new Error(duplicateRefMessage(sourceRef, existing))
    const result = await persistEntry(admin, fundId, portfolioGroup, userId, entry, 'posted')
    if ('error' in result) throw new Error(result.error)
    return { entryId: result.entryId, entry }
  },

  reconcile: async ({ admin, fundId, portfolioGroup }, input) => {
    const { capitalPostings } = await loadPostedLedger(admin, fundId, portfolioGroup)
    const ledger = computeCapitalAccounts(capitalPostings)
    const adminMap = new Map<string, AdminCapitalAccount>(Object.entries(input?.admin ?? {}))
    return reconcileCapital(ledger, adminMap, typeof input?.tolerance === 'number' ? input.tolerance : 0.01)
  },

  run_waterfall: async (_ctx, input) => runWaterfall(Number(input.distributable), input.terms, input.state),

  list_periods: async ({ admin, fundId, portfolioGroup }) => listPeriods(admin, fundId, portfolioGroup),

  // The Periods page's ?entriesFor=<periodId>: what a closed period allocated, from the ledger.
  period_entries: async ({ admin, fundId, portfolioGroup }, input) => {
    const periods = (await listPeriods(admin, fundId, portfolioGroup)) as any[]
    const end = dateArg(input, 'periodEnd')
    const period = input?.period_id
      ? periods.find(p => p.id === String(input.period_id))
      : end ? periods.find(p => p.period_end === end) : null
    if (!input?.period_id && !end) throw new Error('Name the period: period_id (from list_periods) or periodEnd.')
    if (!period) throw new Error(`No period ${input?.period_id ?? `ending ${end}`} on ${portfolioGroup}. list_periods shows them.`)
    if (period.status !== 'closed') throw new Error(`${period.label ?? period.period_end} is not closed, so it has posted no allocation. preview_close shows what closing it would do.`)
    const entries = await loadCloseEntries(admin, fundId, portfolioGroup, period.id)
    return { vehicle: portfolioGroup, period: { id: period.id, label: period.label, start: period.period_start, end: period.period_end }, entries }
  },

  // The Allocation terms page's fee schedule card, and the periods it charges with what is booked.
  fee_schedule: async ({ admin, fundId, portfolioGroup }) => {
    const out = await feeSchedulePeriods(admin, fundId, portfolioGroup)
    if ('error' in out) throw new Error(out.error)
    return { vehicle: portfolioGroup, ...out }
  },

  fee_periods: async ({ admin, fundId, portfolioGroup }) => {
    const out = await listFeePeriods(admin, fundId, portfolioGroup)
    if ('error' in out) throw new Error(out.error)
    return out
  },

  update_fee_periods: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const out = await runFeePeriodAction(admin, {
      fundId, userId: userId ?? null, role: access.role,
      mayTouchInvestments: async () => mayTouchInvestments(access),
    }, portfolioGroup, input ?? {})
    if (out.status >= 400) throw new Error(String(out.body.error ?? 'The fee periods could not be changed.'))
    return { vehicle: portfolioGroup, ...out.body }
  },

  recurring_entries: async ({ admin, fundId, portfolioGroup }) => {
    const out = await listRecurringEntries(admin, fundId, portfolioGroup)
    if ('error' in out) throw new Error(out.error)
    return out
  },

  preview_recurring_entry: async ({ admin, fundId, portfolioGroup }, input) => {
    const dates = Array.isArray(input?.dates) ? input.dates.map(String) : []
    if (!input?.id || dates.length === 0) throw new Error('id and dates are required.')
    const out = await previewRecurring(admin, fundId, portfolioGroup, String(input.id), dates, input?.mode === 'post' ? 'post' : 'draft')
    if ('error' in out) throw new Error(out.error)
    return { vehicle: portfolioGroup, ...out }
  },

  update_recurring_entries: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const out = await runRecurringAction(admin, {
      fundId, userId: userId ?? null, role: access.role,
      mayTouchInvestments: async () => mayTouchInvestments(access),
    }, portfolioGroup, input ?? {})
    if (out.status >= 400) throw new Error(String(out.body.error ?? 'The recurring entries could not be changed.'))
    return { vehicle: portfolioGroup, ...out.body }
  },

  set_fee_schedule: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const saved = await saveFeeSchedule(admin, fundId, portfolioGroup, input?.schedule ?? null, { userId: userId ?? null })
    if ('error' in saved) throw new Error(saved.error)
    return { vehicle: portfolioGroup, schedule: saved.schedule }
  },

  // Closes THROUGH a date, allocating as it goes — the same single path the UI uses.
  //
  // This used to call the legacy `closePeriod`, which locked an arbitrary range and allocated
  // NOTHING. Any P&L inside that range was then stranded permanently: never allocated to a
  // partner, and unreachable by a real close, because `closeThrough` refuses to overlap an
  // existing period. An external agent could silently and irreversibly break the books.
  //
  // The close is the only allocation path. There is no second one.
  close_period: async ({ admin, fundId, portfolioGroup, userId, deadline }, input) => {
    const through = String(input.periodEnd ?? input.through ?? '')
    if (!through) throw new Error('periodEnd (the date to close through) is required')
    const result = await closeThrough(admin, fundId, portfolioGroup, userId, through, { budgetMs: closeBudgetWithin(deadline) })
    if ('error' in result) throw new Error(result.error)
    return result
  },

  // The Periods page's preview: what closing through a date would do, changing nothing.
  preview_close: async ({ admin, fundId, portfolioGroup }, input) => {
    const through = String(input?.periodEnd ?? input?.through ?? '')
    if (!through) throw new Error('periodEnd (the date to close through) is required')
    const result = await previewCloseThrough(admin, fundId, portfolioGroup, through)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  // The Periods page's suggested entries (lib/accounting/close-suggestions.ts), for the same window
  // the page offers them for: the first open month through periodEnd. A dry run lists them; with
  // ids it makes those drafts, refusing if the suggestions moved since they were listed.
  create_suggested_drafts: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const end = dateArg(input, 'periodEnd') ?? dateArg(input, 'through')
    if (!end) throw new Error('periodEnd (YYYY-MM-DD, the end of the window) is required')
    const start = await nextCloseStart(admin, fundId, portfolioGroup)
    if (!start) throw new Error('Nothing is available to close, so there is nothing to suggest.')
    if (end < start) throw new Error(`periodEnd ${end} is before the first open month, which starts ${start}.`)
    const ids = Array.isArray(input?.ids) ? input.ids.filter((id: unknown): id is string => typeof id === 'string' && !!id) : []
    if (input?.dryRun === true || ids.length === 0) {
      const suggestions = await loadCloseEntrySuggestions(admin, fundId, portfolioGroup, start, end)
      const names = await accountNames(admin, fundId, portfolioGroup)
      return {
        vehicle: portfolioGroup, window: { start, end }, dryRun: true,
        suggestions: suggestions.map(s => ({
          id: s.id, title: s.title, entryDate: s.entryDate, memo: s.memo, why: s.detail,
          basis: s.basis, requiredForClose: s.required, sourceType: s.sourceType,
          lines: s.postings.map(p => ({ account: names.get(p.accountId) ?? p.accountId, amount: p.amount, lpEntityId: p.lpEntityId ?? null })),
        })),
        next: suggestions.length === 0
          ? 'Nothing to suggest for this window.'
          : 'Call again with ids to create the ones to keep as drafts, then post them with post_drafts.',
      }
    }
    const result = await createSuggestedDrafts(admin, fundId, portfolioGroup, userId, start, end, ids)
    if ('error' in result) throw new Error(result.error)
    return { vehicle: portfolioGroup, window: { start, end }, created: result.created, next: 'Review the drafts, then post them with post_drafts (ids).' }
  },

  // The Periods page's Reopen: the same lib function, reason and audit event (lib/accounting/reopen.ts).
  // Admin-only (ADMIN_ONLY_TOOLS), so from chat it is staged for an admin to approve.
  reopen_period: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    if (!userId) throw new Error('Reopening a period needs a signed-in user to record on the audit trail.')
    const result = await reopenClosedPeriods(admin, { fundId, userId }, portfolioGroup, {
      id: input?.period_id, fromDate: input?.from_date, reason: input?.reason,
    })
    if (!result.ok) throw new Error(result.error)
    return { vehicle: portfolioGroup, ...result.value }
  },

  // Re-split a vehicle's posted entries under today's partner terms and commitment history
  // (lib/accounting/reallocate.ts). Admin-only (ADMIN_ONLY_TOOLS): it rewrites every partner's
  // capital account in the window. Resumable for time: pass back `cursor` while `remaining` > 0.
  reallocate_vehicle: async ({ admin, fundId, portfolioGroup, userId, deadline }, input) => {
    const from = dateArg(input, 'from')
    if (!from) throw new Error('from (the first date to re-split, YYYY-MM-DD) is required')
    const result = await reallocateVehicle(admin, fundId, portfolioGroup, userId, {
      from, through: dateArg(input, 'through') ?? null, cursor: input?.cursor ? String(input.cursor) : null,
      budgetMs: closeBudgetWithin(deadline),
    })
    if ('error' in result) throw new Error(result.cursor ? `${result.error} (cursor: ${result.cursor})` : result.error)
    return result
  },

  // Pages instead of truncating: `truncated` + `cursor` when the text would be too large to return.
  export_ledger_text: async ({ admin, fundId, portfolioGroup }, input) => {
    return exportLedgerTextPage(admin, fundId, portfolioGroup, {
      start: dateArg(input, 'start'),
      end: dateArg(input, 'end') ?? dateArg(input, 'asOf'),
      cursor: input?.cursor,
    })
  },

  post_ledger_text: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    return postLedgerText(admin, fundId, portfolioGroup, userId, String(input.text ?? ''), input.status, input.reviewToken, hasAccess(access, 'lp_capital', 'read'))
  },

  import_bank_transactions: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const result = await importBankTransactions(admin, fundId, portfolioGroup, userId, String(input.csv ?? ''), String(input.source ?? 'csv'), input.reviewToken, hasAccess(access, 'lp_capital', 'read'))
    // A review hold is not a failure: return the differences and their token, as post_ledger_text
    // does. Throwing here dropped both, so an agent could never present them or supply the token.
    if ('error' in result && result.importReview) return { imported: 0, reviewRequired: true, error: result.error, importReview: result.importReview }
    if ('error' in result) throw new Error(result.error)
    return result
  },

  journal_import_accounts: async ({ admin, fundId, portfolioGroup }, input) => {
    return proposeQbAccounts(admin, fundId, portfolioGroup, qbInput(input), journalSource(input?.source))
  },

  save_journal_mapping: async ({ admin, fundId, portfolioGroup }, input) => {
    if (!Array.isArray(input?.rows)) throw new Error('rows[] is required')
    return saveQbMappings(admin, fundId, portfolioGroup, input.rows, journalSource(input?.source))
  },

  import_journal: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const source = journalSource(input?.source)
    const { transactions, errors } = qbInput(input)
    const result = await importQbJournal(admin, {
      fundId,
      group: portfolioGroup,
      source,
      userId,
      transactions,
      parseErrors: errors,
      dryRun: !!input?.dryRun,
      reviewToken: input?.reviewToken ?? null,
      includeLp: hasAccess(access, 'lp_capital', 'read'),
      sourceLabel: typeof input?.sourceLabel === 'string' ? input.sourceLabel : `agent (${source})`,
    })
    // A review hold is not a failure — same shape as import_bank_transactions.
    if ('reviewRequired' in result) return { created: 0, reviewRequired: true, error: result.error, importReview: result.importReview }
    return result
  },

  categorize_bank_transactions: async ({ admin, fundId, portfolioGroup }, input) => {
    const result = await runCategorization(admin, fundId, portfolioGroup, Array.isArray(input?.ids) ? input.ids : undefined)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  book_capital_call: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const result = await bookCapitalCallFromInflow(admin, fundId, portfolioGroup, userId, String(input?.bankTransactionId ?? ''), input?.lpEntityId ? String(input.lpEntityId) : null)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  // The exception work automation leaves behind: matching wires to what was declared, linking a
  // row to an entry already on the books, restoring a row set aside by mistake, settling a line
  // paid in pieces, and chasing the K-1s the holdings owe. Each is the bank, settlements or tax
  // page's own function, so a rule added there reaches chat too.
  book_distribution_from_bank: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const perLp = input?.perLp && typeof input.perLp === 'object'
      ? new Map<string, number>(Object.entries(input.perLp).map(([k, v]) => [k, Number(v)]))
      : null
    const result = await bookDistributionFromOutflow(admin, fundId, portfolioGroup, userId, String(input?.bankTransactionId ?? ''), perLp, input?.lpEntityId ? String(input.lpEntityId) : null)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  auto_match_bank_capital: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const ids = Array.isArray(input?.bankTransactionIds) ? input.bankTransactionIds.map(String) : undefined
    const result = await autoMatchOpenCapital(admin, fundId, portfolioGroup, userId, ids)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  bank_call_candidates: async ({ admin, fundId, portfolioGroup }) =>
    capitalCallCandidates(admin, fundId, portfolioGroup),

  link_bank_transaction: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const result = await linkInflowToEntry(admin, fundId, portfolioGroup, String(input?.bankTransactionId ?? ''), String(input?.entryId ?? ''), userId)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  restore_bank_transaction: async ({ admin, fundId, portfolioGroup }, input) => {
    const result = await restoreBankTransaction(admin, fundId, portfolioGroup, String(input?.bankTransactionId ?? ''))
    if ('error' in result) throw new Error(result.error)
    return result
  },

  capital_settlements: async ({ admin, fundId, portfolioGroup }, input) => {
    const kind = input?.kind
    if (kind !== 'call' && kind !== 'distribution') throw new Error('kind must be call or distribution')
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const [payments, reviews] = await Promise.all([
      loadSettlements(admin, fundId, portfolioGroup, kind === 'call' ? 'receivable' : 'payable'),
      loadSettlementReviews(admin, fundId, vehicleId, kind),
    ])
    return { payments, reviews }
  },

  review_capital_settlement: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    if (!vehicleId) throw new Error(`"${portfolioGroup}" is not in this fund's vehicle registry`)
    const result = await reviewCapitalSettlement(admin, fundId, vehicleId, userId, input)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  holding_k_ones: async ({ admin, fundId, portfolioGroup }, input) => {
    const taxYear = Number(input?.taxYear)
    if (!Number.isInteger(taxYear)) throw new Error('A four-digit taxYear is required')
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    if (!vehicleId) throw new Error(`Unknown vehicle "${portfolioGroup}"`)
    return loadK1Dependencies(admin, fundId, vehicleId, taxYear)
  },

  mark_holding_k_one: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    if (!userId) throw new Error('Recording a K-1 needs a signed-in member.')
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    if (!vehicleId) throw new Error(`Unknown vehicle "${portfolioGroup}"`)
    return unwrap(await markReceivedK1(admin, fundId, userId, vehicleId, input))
  },

  tax_adjustments: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const taxYear = Number(input?.taxYear)
    if (!Number.isInteger(taxYear)) throw new Error('A four-digit taxYear is required')
    const result = await postTaxAdjustments(admin, fundId, portfolioGroup, userId ?? null, taxYear, { preview: true })
    if ('error' in result) throw new Error(result.error)
    return result
  },

  post_tax_adjustments: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    if (!userId) throw new Error('Posting tax adjustments needs a signed-in member.')
    const taxYear = Number(input?.taxYear)
    if (!Number.isInteger(taxYear)) throw new Error('A four-digit taxYear is required')
    const result = await postTaxAdjustments(admin, fundId, portfolioGroup, userId, taxYear, {
      inceptionDate: typeof input?.inceptionDate === 'string' ? input.inceptionDate : undefined,
    })
    if ('error' in result) throw new Error(result.error)
    await auditTaxRun(admin, { fundId, userId }, portfolioGroup, taxYear, result)
    if (result.missingAccounts.length > 0) throw new Error(missingAccountsMessage(result.missingAccounts))
    return result
  },

  set_bank_transaction_account: async ({ admin, fundId, portfolioGroup }, input) => {
    const result = await setBankTransactionAccount(admin, fundId, portfolioGroup, String(input?.bankTransactionId ?? ''), input?.accountCode, 'ai', { replaceSplit: input?.replaceSplit === true })
    if ('error' in result) throw new Error(result.error)
    return result
  },

  ignore_bank_transaction: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const result = await ignoreBankTransaction(admin, fundId, portfolioGroup, userId ?? null, String(input?.bankTransactionId ?? ''), { reason: auditReason(input?.reason) })
    if ('error' in result) throw new Error(result.error)
    return result
  },

  unpost_bank_transaction: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const result = await unpostBankTransaction(admin, fundId, portfolioGroup, userId ?? null, String(input?.bankTransactionId ?? ''), auditReason(input?.reason), access.role)
    if ('error' in result) throw new Error(result.error)
    return result
  },

  post_bank_transaction: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const result = await postBankTransaction(admin, fundId, portfolioGroup, userId, String(input?.bankTransactionId ?? ''), { investments: mayTouchInvestments(access) })
    if ('error' in result) throw new Error(String(result.error))
    return result
  },

  // The journal's bulk post, one page per call (each post adopts and may allocate, so a page is
  // kept small enough to finish inside a request).
  post_drafts: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const result = await runBulkDraftAction(admin, {
      fundId, vehicleId, group: portfolioGroup, action: 'post', scope: readBulkScope(input), userId,
      investments: mayTouchInvestments(access), allocate: input?.allocate !== false, batchSize: 100,
    })
    if (!result.ok) throw new Error(String((result.error as any)?.message ?? result.error))
    const { changed, skipped, warnings, hasMore, cursor } = result.outcome
    return { posted: changed, skipped, warnings, hasMore, cursor }
  },

  // The entry form's Save on a draft (PUT /api/accounting/journal), through the same function:
  // lib/accounting/journal-edit.ts. Accounts may be named by code (resolved in this entity's chart)
  // or by id; either way validatePostings refuses an account or partner from elsewhere.
  edit_draft_entry: async ({ admin, fundId, portfolioGroup, userId, access }, input) => {
    const entryId = String(input?.entry_id ?? '')
    if (!entryId) throw new Error('entry_id is required')
    if (!Array.isArray(input?.postings) || input.postings.length === 0) throw new Error('postings must list every line of the entry')
    const codes = await accountIdByCode(admin, fundId, portfolioGroup)
    const postings = input.postings.map((p: any) => {
      let accountId: string | undefined
      if (p?.accountCode != null && p.accountCode !== '') {
        accountId = codes.get(String(p.accountCode))
        if (!accountId) throw new Error(`Unknown account code ${p.accountCode} for ${portfolioGroup}`)
      } else if (typeof p?.accountId === 'string' && p.accountId) {
        accountId = p.accountId
      } else {
        throw new Error('Each posting needs an accountCode or accountId')
      }
      return { accountId, amount: p?.amount, lpEntityId: p?.lpEntityId ?? null }
    })
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const body: Record<string, unknown> = { id: entryId, postings }
    for (const k of ['entryDate', 'memo', 'reference', 'vendorId', 'adjusting', 'sourceType']) {
      if (input && k in input) body[k] = input[k]
    }
    const out = await editDraftEntry(admin, {
      fundId, userId: userId ?? null,
      proposing: !!access && isProposer(access, vehicleId),
      mayTouchInvestments: async () => mayTouchInvestments(access),
    }, portfolioGroup, vehicleId, body, { keepOmitted: true })
    const removed = (out.body.removedTransactions as unknown[] | undefined) ?? []
    const unlinked = (out.body.unlinkedRegisterRows as unknown[] | undefined) ?? []
    if (out.status >= 400) {
      const gone = removed.length > 0 ? ` These investment transactions were already deleted: ${JSON.stringify(removed)}.` : ''
      throw new Error(String(out.body.error ?? 'The draft could not be saved.') + gone)
    }
    const e = out.body as any
    return {
      entryId, status: e.status ?? 'draft', entryDate: e.entry_date, memo: e.memo ?? null, reference: e.reference ?? null,
      postings: ((e.journal_postings as any[]) ?? []).map(p => ({ accountId: p.account_id, amount: Number(p.amount), lpEntityId: p.lp_entity_id ?? null })),
      ...(removed.length > 0 ? { removedTransactions: removed } : {}),
      ...(unlinked.length > 0 ? { unlinkedRegisterRows: unlinked } : {}),
      next: 'Still a draft. Post it with post_drafts (ids: [entryId]) once it looks right.',
    }
  },

  // The journal's bulk discard (api/accounting/journal/bulk-void): drafts only, never a posted entry.
  discard_drafts: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    const result = await runBulkDraftAction(admin, {
      fundId, vehicleId, group: portfolioGroup, action: 'void', scope: readBulkScope(input), userId,
    })
    if (!result.ok) throw new Error(String((result.error as any)?.message ?? result.error))
    const { changed, skipped, hasMore, cursor } = result.outcome
    return { discarded: changed, skipped, hasMore, cursor }
  },

  list_bank_transactions: async ({ admin, fundId, portfolioGroup }, input) => {
    const { limit, offset } = pageArgs(input, 500, 1000)
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    let q = admin
      .from('bank_transactions' as any)
      .select('id, txn_date, amount, description, counterparty, status, suggested_account_code, journal_entry_id', { count: 'exact' })
      .eq('fund_id', fundId)
      .eq('vehicle_id', vehicleId)
    if (input?.status) q = q.eq('status', String(input.status))
    const start = dateArg(input, 'start'), end = dateArg(input, 'end')
    if (start) q = q.gte('txn_date', start)
    if (end) q = q.lte('txn_date', end)
    const { data, error, count } = await q.order('txn_date', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit - 1)
    if (error) throw new Error(`Bank transactions could not be read: ${error.message}`)
    return pageResult((data as any[]) ?? [], offset, limit, count, 'list_bank_transactions', 'transactions')
  },

  bank_reconciliation: async ({ admin, fundId, portfolioGroup }) => {
    const { accounts, postings, sourcedPostings } = await loadPostedLedger(admin, fundId, portfolioGroup)
    const cash = accounts.find(a => a.code === '1000')
    const ledgerCashBalance = cash ? (accountBalances(postings).get(cash.id) ?? 0) : 0
    const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
    // Every row, paged: past 1000 the unmatched count and difference were silently understated.
    const data = await fetchAllRows<any>((f, t) => admin.from('bank_transactions' as any).select('id, txn_date, amount, status, journal_entry_id').eq('fund_id', fundId).eq('vehicle_id', vehicleId).neq('status', 'ignored').order('id').range(f, t))
    const transfers = cashTransferEntryIds(sourcedPostings, cash?.id)
    const txns: BankTxnState[] = data.map(t => ({ amount: Number(t.amount), matched: t.status === 'reconciled', cashTransfer: transfers.has(t.journal_entry_id) }))
    return summarizeBankRec(txns, ledgerCashBalance, openingCashBefore(postings, cash?.id, data.map(t => t.txn_date)))
  },

  list_entity_documents: async ({ admin, fundId, portfolioGroup, userId }) =>
    listEntityDocuments(await documentScope(admin, fundId, portfolioGroup, userId)),

  entity_document_upload_url: async ({ admin, fundId, portfolioGroup, userId }, input) =>
    entityDocumentUploadUrl(await documentScope(admin, fundId, portfolioGroup, userId), input ?? {}),

  add_entity_document: async ({ admin, fundId, portfolioGroup, userId }, input) =>
    addEntityDocument(await documentScope(admin, fundId, portfolioGroup, userId), input ?? {}),
}

/** The resolved vehicle a document tool works in. The dispatcher has already checked the caller can see it. */
async function documentScope(admin: SupabaseClient, fundId: string, portfolioGroup: string, userId: string | null) {
  const vehicleId = await vehicleIdByName(admin, fundId, portfolioGroup)
  if (!vehicleId) throw new Error(`Unknown vehicle "${portfolioGroup}"`)
  return { admin, fundId, vehicleId, userId }
}

const VEHICLE_PROP = { type: 'string', description: 'vehicle (portfolio_group), or a management company by name; optional when the fund has a single vehicle' }

/** Bind a domain's manifest to its handlers, failing loudly if either side is missing one. */
function bind(manifest: AgentToolMeta[], handlers: Record<string, AgentToolHandler>): AgentTool[] {
  return manifest.map(meta => {
    const handler = handlers[meta.name]
    if (!handler) throw new Error(`No handler for agent tool ${meta.name}`)
    return { ...meta, handler }
  })
}

/**
 * The whole tool surface, across every domain the firm has. One registry, so MCP and REST
 * expose the same thing and an agent can move between "what is in the pipeline", "what
 * does the fund own", "what do the LPs hold" and "what do the books say" without changing
 * endpoints or keys.
 *
 * LEDGER TOOLS ARE THE ODD ONE OUT, and that is the only thing `domain` changes at
 * dispatch. A ledger tool operates on ONE set of books, so the caller must land on exactly
 * one vehicle and we inject `vehicle` as that scope. Every other domain is fund-wide — a
 * company can sit in several vehicles, a deal sits in none — so `vehicle` is at most an
 * optional filter they declare themselves. Forcing them to pick one would make "list every
 * company" (or every deal) impossible on a multi-vehicle fund.
 */
/** The same for tools on ONE entity's books: the dispatcher resolves the entity, `vehicle` names it. */
function bindLedger(manifest: AgentToolMeta[], handlers: Record<string, AgentToolHandler>): AgentTool[] {
  return bind(manifest, handlers).map(tool => ({
    ...tool,
    domain: 'ledger' as const,
    inputSchema: { ...tool.inputSchema, properties: { ...(tool.inputSchema.properties ?? {}), vehicle: VEHICLE_PROP } },
  }))
}

export const AGENT_TOOLS: AgentTool[] = [
  ...bindLedger(AGENT_TOOL_MANIFEST, HANDLERS),
  ...bindLedger(ENTITY_OPERATIONS_TOOL_MANIFEST, OPERATIONS_HANDLERS),
  ...bindLedger(RECEIPT_TOOL_MANIFEST, RECEIPT_HANDLERS),
  ...bindLedger(WATERFALL_TERMS_TOOL_MANIFEST, WATERFALL_TERMS_HANDLERS),
  ...bindLedger(GP_LINK_TOOL_MANIFEST, GP_LINK_HANDLERS),
  ...bindLedger(ALLOCATION_TERMS_TOOL_MANIFEST, ALLOCATION_TERMS_HANDLERS),
  ...bindLedger(RECYCLING_TOOL_MANIFEST, RECYCLING_HANDLERS),
  ...bindLedger(ILPA_TOOL_MANIFEST, ILPA_HANDLERS),
  ...bindLedger(CREDIT_FACILITY_TOOL_MANIFEST, CREDIT_FACILITY_HANDLERS),
  ...bindLedger(ADMIN_REPORTING_TOOL_MANIFEST, ADMIN_REPORTING_HANDLERS),
  ...bindLedger(STATEMENT_REVIEW_TOOL_MANIFEST, STATEMENT_REVIEW_HANDLERS),
  ...bindLedger(LETTER_RECONCILIATION_TOOL_MANIFEST, LETTER_RECONCILIATION_HANDLERS),
  ...bindLedger(TAX_TOOL_MANIFEST, TAX_HANDLERS),
  ...bindLedger(GP_ECONOMICS_TOOL_MANIFEST, GP_ECONOMICS_HANDLERS),
  ...bindLedger(BOOKS_LEDGER_TOOL_MANIFEST, BOOKS_HANDLERS),
  ...bindLedger(FUND_OPS_TOOL_MANIFEST, FUND_OPS_HANDLERS),
  ...bind(BOOKS_FUND_TOOL_MANIFEST, BOOKS_HANDLERS),
  ...bind(PORTFOLIO_TOOL_MANIFEST, PORTFOLIO_HANDLERS),
  ...bind(HOLDING_TOOL_MANIFEST, HOLDING_HANDLERS),
  ...bind(VALUATION_TOOL_MANIFEST, VALUATION_HANDLERS),
  ...bind(DILIGENCE_TOOL_MANIFEST, DILIGENCE_HANDLERS),
  ...bind(DEALS_TOOL_MANIFEST, DEALS_HANDLERS),
  ...bind(LP_TOOL_MANIFEST, { ...LP_HANDLERS, ...LP_RECORD_HANDLERS }),
  ...bind(DOCUMENT_TOOL_MANIFEST, DOCUMENT_HANDLERS),
  ...bind(CONSTRUCTION_TOOL_MANIFEST, CONSTRUCTION_HANDLERS),
  ...bind(FORECAST_TOOL_MANIFEST, FORECAST_HANDLERS),
  ...bind(SETUP_TOOL_MANIFEST, SETUP_HANDLERS),
  ...bind(FUND_CONNECTION_TOOL_MANIFEST, FUND_CONNECTION_HANDLERS),
  ...bind(REPORT_TOOL_MANIFEST, REPORT_HANDLERS),
  ...bind(LETTER_TOOL_MANIFEST, LETTER_HANDLERS),
  ...bind(MEMO_TOOL_MANIFEST, MEMO_HANDLERS),
  ...bind(QUERY_TOOL_MANIFEST, QUERY_HANDLERS),
  ...bind(OPERATIONS_TOOL_MANIFEST, OPERATIONS_HANDLERS),
  ...bind(ASKS_TOOL_MANIFEST, ASKS_HANDLERS),
  ...bind(MONITORING_TOOL_MANIFEST, MONITORING_HANDLERS),
  ...bind(LP_PORTAL_TOOL_MANIFEST, LP_PORTAL_HANDLERS),
  ...bind(LP_RELATIONS_TOOL_MANIFEST, LP_RELATIONS_HANDLERS),
  ...bind(RECORD_TOOL_MANIFEST, RECORD_HANDLERS),
  ...bind(CHECKLIST_TOOL_MANIFEST, CHECKLIST_HANDLERS),
  ...bind(WALLET_TOOL_MANIFEST, WALLET_HANDLERS),
  ...bind(MAILBOX_TOOL_MANIFEST, MAILBOX_HANDLERS),

  // Offered only with AGENT_DESTRUCTIVE_ACTIONS=true, and always staged for an admin (lib/agent/destructive.ts).
  ...bindLedger(DESTRUCTIVE_LEDGER_TOOL_MANIFEST, DESTRUCTIVE_HANDLERS), ...bind(DESTRUCTIVE_TOOL_MANIFEST, DESTRUCTIVE_HANDLERS),

  ...bind(UPLOAD_TOOL_MANIFEST, UPLOAD_HANDLERS),
  ...bind(COMPANY_DOCUMENT_TOOL_MANIFEST, COMPANY_DOCUMENT_HANDLERS),
  ...bind(NEWS_TOOL_MANIFEST, NEWS_HANDLERS),
  ...bind(DIGEST_TOOL_MANIFEST, DIGEST_HANDLERS),
  ...bind(SERVER_AI_TOOL_MANIFEST, SERVER_AI_HANDLERS),
]

export function getTool(name: string): AgentTool | undefined {
  return AGENT_TOOLS.find(t => t.name === name)
}

/** Ledger tools are scoped to a vehicle; portfolio tools are scoped to the fund. */
export function isLedgerTool(tool: AgentToolMeta): boolean {
  return (tool.domain ?? 'ledger') === 'ledger'
}

/**
 * The dispatch grouping's access domain, where a tool doesn't name its own. A default, not a
 * synonym: `ledger` covers plain bookkeeping, but several ledger tools are really LP capital or GP
 * economics and say so via `accessDomain`.
 */
const ACCESS_DOMAIN_BY_DISPATCH: Record<NonNullable<AgentToolMeta['domain']>, Domain> = {
  ledger: 'accounting',
  portfolio: 'portfolio',
  diligence: 'diligence',
  deals: 'dealflow',
  lp: 'lp_capital',
}

/** Which content area a tool touches — the question `authorizeToolUse` answers against. */
export function accessDomainFor(tool: AgentToolMeta): Domain {
  return tool.accessDomain ?? ACCESS_DOMAIN_BY_DISPATCH[tool.domain ?? 'ledger']
}

/**
 * The fund-level switch a tool answers to, if it named one.
 *
 * Domains that span several switches have no `primaryFeature`, and `effectiveAccess` with no
 * feature treats the ceiling as open — so a tool under `portfolio`/`relationships`/`lp_relations`
 * that doesn't name its key is NOT subject to hidden/off over MCP, admins included. Web routes
 * name theirs in route-domains.ts; this is the same idea for tools.
 */
export function accessFeatureFor(tool: AgentToolMeta): FeatureKey | undefined {
  return tool.accessFeature
}

/**
 * Does this caller's tool list show this tool? One rule for MCP's tools/list and the API's GET, so
 * the two doors never disagree (tests/three-door-parity.test.ts): read or write at the tool's own
 * level, and a proposable write for a proposer too, since calling it makes a proposal.
 */
export function toolListedFor(access: AccessContext, tool: AgentToolMeta): boolean {
  // An area tool (fund records) is for anyone with read on Records who reads some area; filing
  // also needs write on Records, which the read-only demo never has.
  if (tool.areaInput) return readableAreas(access).length > 0 && (tool.scope === 'read' || canFileRecords(access))
  // A checklist tool: some record type this person can see (read) or work (write); the call's own
  // record type is checked in lib/checklists.
  if (tool.checklistInput) return checklistAccessProblem(access, { need: tool.scope }) === null
  const need = tool.scope === 'write' && tool.proposable === true ? 'propose' : tool.scope
  return hasAccess(access, accessDomainFor(tool), need, accessFeatureFor(tool))
}

/**
 * Tools whose domain depends on their INPUT. Only one so far, and it earns its keep: `allocation`
 * runs the whole period close — fees, expenses, gains — which is ordinary accounting work, but the
 * same tool with `action: 'carry'` computes and returns each partner's carry. Gating the tool at
 * gp_economics would lock ops staff out of the close; gating it at accounting would hand them the
 * carry. So the action decides.
 */
const INPUT_ELEVATIONS: Record<string, (input: any) => Domain | null> = {
  allocation: input => (input?.action === 'carry' ? 'gp_economics' : null),
}

/** The domain a specific CALL touches, accounting for input-dependent elevation. */
export function accessDomainForCall(tool: AgentToolMeta, input: unknown): Domain {
  const area = (input as any)?.area
  if (tool.areaInput && isRecordArea(area)) return area
  return INPUT_ELEVATIONS[tool.name]?.(input) ?? accessDomainFor(tool)
}

/**
 * May this credential make this call? The one rule MCP's tools/call, POST /api/agent and a staged
 * run's steps all apply, so the doors can't disagree on it (tests/three-door-parity.test.ts): the
 * credential's scope, then the owner's grant for the CALL's domain (`accessDomainForCall`), with a
 * proposer let through on a proposable write. An area tool answers to lib/records/areas.ts instead.
 * `proposals: false` is for a staged run, whose steps an approver runs as themselves.
 */
export function authorizeToolCall(
  tool: AgentToolMeta,
  auth: ResolvedKey,
  access: AccessContext,
  input: unknown,
  opts: { proposals?: boolean } = {},
): string | null {
  if (tool.areaInput) {
    if (tool.scope === 'write' && !auth.scopes.includes('write')) return 'This credential is read-only.'
    return recordAccessProblem(access, { area: (input as any)?.area, filing: tool.scope === 'write' })
  }
  if (tool.checklistInput) {
    if (tool.scope === 'write' && !auth.scopes.includes('write')) return 'This credential is read-only.'
    return checklistAccessProblem(access, { recordType: (input as any)?.record_type, need: tool.scope })
  }
  return authorizeToolUse(tool.scope, auth, access, accessDomainForCall(tool, input), accessFeatureFor(tool), opts.proposals !== false && tool.proposable === true)
}

/**
 * Resolve the vehicle (portfolio_group) a call targets: the explicit `vehicle` argument, or the
 * sole vehicle if the fund has exactly one. Throws (with the list) when it's ambiguous.
 *
 * THE REQUESTED NAME IS VALIDATED AGAINST THE REGISTRY. It used to be returned verbatim — and
 * since every accounting route funnels through here (via `resolveGroupOr400`), an arbitrary
 * string reached the whole module. Most callees survived because `vehicleIdByName` returns null
 * and they refuse; the chart-seed path did not, and would happily insert ~40 chart rows with
 * `vehicle_id = NULL` and the caller's made-up name, repeatable with a fresh string every time.
 * Those rows are invisible to every read (all of which filter on `vehicle_id`), which is exactly
 * the orphan class the rest of the module works hard to prevent.
 *
 * Validating once, here, closes it everywhere instead of per-callee.
 */
/**
 * The vehicle a tool call runs against. Portfolio tools get an empty string: they never
 * read `ctx.portfolioGroup` (they take `vehicle` from their own input as a filter), and
 * making them resolve one would throw on any fund with more than one vehicle.
 */
export async function resolveVehicleForTool(
  tool: AgentToolMeta,
  admin: _Sb,
  fundId: string,
  requested: string | undefined,
  /** The credential owner's access — required, so a tool can only reach their entities. */
  access: AccessContext,
): Promise<string> {
  if (!isLedgerTool(tool)) return ''
  // A NAMED entity may be a management company. Its books are gated on `management_company` as
  // well as the `accounting` grant the caller has already cleared (the same conjunction
  // `assertVehicleDomain` applies to /api/accounting/*), so it resolves through
  // resolveVehicleWithAccess, which opts in and checks that grant at the tool's own level before
  // returning. The unnamed default still never picks a manco.
  //
  // Either way, a write is held to the member's level in that entity (fund_member_vehicles.level):
  // a read cap refuses it, and a propose cap allows only a tool that makes proposals (post_entry).
  const opts = { proposals: tool.proposable === true }
  if (requested?.trim()) return (await resolveVehicleWithAccess(admin, access, requested, tool.scope, opts)).name
  const name = await resolveVehicle(admin, fundId, requested, { access })
  await assertEntityWrite(admin, access, name, tool.scope, opts)
  return name
}

/** Journal-import tool input: structured `transactions` from a connector, or a pasted QuickBooks Journal `text`. */
function qbInput(input: any) {
  if (Array.isArray(input?.transactions)) return normalizeQbTransactions(input.transactions)
  if (typeof input?.text === 'string' && input.text.trim()) return parseQbJournal(input.text)
  throw new Error('Pass transactions (structured) or text (a Journal report export).')
}
