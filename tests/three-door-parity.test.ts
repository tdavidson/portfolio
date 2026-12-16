import { describe, it, expect } from 'vitest'

/**
 * THE THREE DOORS AGREE.
 *
 * Everything a person can do in this app, they can do three ways: the web (a route under
 * app/api, gated by proxy.ts against ROUTE_DOMAINS and ADMIN_ONLY_ROUTES), MCP (an assistant's
 * tools/call, gated by authorizeMcpTool) and the REST agent API (POST /api/agent, gated by
 * authorizeToolUse and the dispatcher's admin-only check). Each door has its own registry, so they
 * can drift apart without anyone noticing: a preset that can post journal entries on the web but
 * not over MCP, or the reverse, which is worse.
 *
 * This runs every role a fund hands out (the access presets, an admin, the demo viewer, and a
 * member with nothing) through pairs of a web route and the tool that does the same thing, and
 * requires the same answer from all three doors. It also requires MCP's tool list and the API's to
 * show each person the same tools.
 *
 * What it does not decide: whether a deployment offers destructive tools at all
 * (AGENT_DESTRUCTIVE_ACTIONS), and whether a chat's write is staged for approval. Those are about
 * how a change is made, not who may make it. Entity scoping is pinned in lib/access/engagements.test.ts.
 *
 * Adding a tool that mirrors a route? Add the pair below.
 */

import { ROUTE_DOMAINS, requiredLevel } from '@/lib/access/route-domains'
import { ADMIN_ONLY_ACTIONS, adminOnlyRule } from '@/lib/access/admin-only'
import { hasAccess, type AccessContext, type AccessLevel } from '@/lib/access/effective'
import { ACCESS_PRESETS } from '@/lib/access/presets'
import type { Domain } from '@/lib/access/domains'
import { DEFAULT_FEATURE_VISIBILITY, type FeatureVisibilityMap } from '@/lib/types/features'
import { AGENT_TOOLS, accessDomainForCall, accessFeatureFor, getTool, toolListedFor } from '@/lib/accounting/agent-tools'
import { authorizeToolUse, type ResolvedKey } from '@/lib/accounting/api-keys'
import { adminOnlyRefusal } from '@/lib/agent/dispatch'
import { authorizeMcpTool, listableTools, MCP_TOOLS } from '@/lib/mcp-apps/server'
import { isProposer } from '@/lib/accounting/proposals'
import { isToolOffered } from '@/lib/agent/destructive'

// Every switch on, so the comparison is about grants and roles, not a fund's feature choices.
const ALL_ON = Object.fromEntries(Object.keys(DEFAULT_FEATURE_VISIBILITY).map(k => [k, 'everyone'])) as FeatureVisibilityMap

const person = (role: AccessContext['role'], grants: Partial<Record<Domain, AccessLevel>> = {}): AccessContext => ({
  fundId: 'f1', userId: 'u1', role, features: ALL_ON, grants, defaults: {}, vehicles: { all: true, ids: [] },
})

const PEOPLE: [string, AccessContext][] = [
  ['admin', person('admin')],
  ['demo viewer', person('viewer')],
  ['member with nothing', person('member')],
  ...ACCESS_PRESETS.map(p => [`${p.label} preset`, person('member', p.grants)] as [string, AccessContext]),
]

/** A script's API key: not an assistant credential, so admin-only writes are refused rather than staged. */
const scriptKey = (access: AccessContext): ResolvedKey => ({
  fundId: access.fundId, keyId: 'key_script', userId: access.userId, role: access.role, scopes: ['read', 'write'],
})

interface Pair {
  /** What a person is doing, for the failure message. */
  what: string
  route: string
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: Record<string, unknown>
  tool: string
  input?: Record<string, unknown>
  /**
   * An admin-only check the route's handler makes itself rather than through ADMIN_ONLY_ROUTES
   * (the tool's twin is in ADMIN_ONLY_TOOLS or the shared service).
   */
  handlerAdminOnly?: true
  /**
   * What the route's handler lets a proposer do once the gate has passed them at `propose`. The
   * journal takes a proposer's new entry and their withdrawal of their own proposal; nothing else.
   */
  proposer?: 'allowed' | 'refused'
}

const PAIRS: Pair[] = [
  { what: 'read the journal', route: 'api/accounting/journal', method: 'GET', tool: 'list_journal' },
  { what: "read a deal's diligence rounds", route: 'api/diligence/[id]/rounds', method: 'GET', tool: 'diligence_rounds' },
  { what: 'start the next diligence round', route: 'api/diligence/[id]/rounds', method: 'POST', tool: 'diligence_round_save' },
  { what: 'close or rename a diligence round', route: 'api/diligence/[id]/rounds/[roundId]', method: 'PATCH', tool: 'diligence_round_save' },
  { what: 'make a journal entry (a proposal for a proposer)', route: 'api/accounting/journal', method: 'POST', body: { status: 'draft' }, tool: 'post_entry', proposer: 'allowed' },
  { what: 'edit a draft entry (their own proposal for a proposer)', route: 'api/accounting/journal', method: 'PUT', tool: 'edit_draft_entry', proposer: 'allowed' },
  { what: 'withdraw their own proposal', route: 'api/accounting/journal', method: 'PATCH', body: { action: 'void' }, tool: 'withdraw_proposal', proposer: 'allowed' },
  // A draft is discarded (discard_drafts); voiding a POSTED entry is admin-only, which the handler
  // checks from the row (journal-state.ts) and void_entry carries in ADMIN_ONLY_TOOLS.
  { what: 'void a posted entry', route: 'api/accounting/journal', method: 'PATCH', body: { action: 'void' }, tool: 'void_entry', proposer: 'refused', handlerAdminOnly: true },
  { what: 'discard drafts', route: 'api/accounting/journal/bulk-void', method: 'POST', tool: 'discard_drafts' },
  { what: 'post drafts', route: 'api/accounting/journal/bulk-post', method: 'POST', tool: 'post_drafts' },
  { what: 'unpost an entry', route: 'api/accounting/journal', method: 'PATCH', body: { action: 'unpost' }, tool: 'unpost_entry', proposer: 'refused' },
  { what: 'reverse an entry', route: 'api/accounting/journal', method: 'PATCH', body: { action: 'reverse' }, tool: 'reverse_entry', proposer: 'refused' },
  { what: 'close a period', route: 'api/accounting/periods', method: 'POST', body: { action: 'close' }, tool: 'close_period' },
  { what: 'reopen a period', route: 'api/accounting/periods', method: 'POST', body: { action: 'reopen' }, tool: 'reopen_period' },
  { what: 'create suggested close drafts', route: 'api/accounting/periods', method: 'POST', body: { action: 'createSuggestedDrafts' }, tool: 'create_suggested_drafts' },
  { what: "read an entity's status and what needs attention", route: 'api/accounting/status', method: 'GET', tool: 'entity_status' },
  { what: 'read drafts waiting across the firm', route: 'api/accounting/firm/drafts', method: 'GET', tool: 'firm_drafts' },
  { what: 'read the firm overview', route: 'api/accounting/firm', method: 'GET', tool: 'firm_overview' },
  { what: 'read open bank rows across the firm', route: 'api/accounting/bank/firm', method: 'GET', tool: 'firm_bank' },
  { what: "read an entity family's intercompany balances", route: 'api/accounting/firm/family', method: 'GET', tool: 'entity_family' },
  { what: 'read the entries a closed period posted', route: 'api/accounting/periods', method: 'GET', tool: 'period_entries' },
  { what: 'unpost a posted bank row', route: 'api/accounting/bank', method: 'POST', body: { action: 'unpost' }, tool: 'unpost_bank_transaction' },
  { what: 'ignore a bank row, posted ones with a reason', route: 'api/accounting/bank', method: 'POST', body: { action: 'ignore' }, tool: 'ignore_bank_transaction' },
  { what: "read an entity's wire instructions and notice period", route: 'api/accounting/vehicle-settings', method: 'GET', tool: 'entity_call_settings' },
  { what: "change an entity's wire instructions", route: 'api/accounting/vehicle-settings', method: 'PATCH', body: { wireInstructions: 'x' }, tool: 'set_entity_call_settings', input: { wire_instructions: 'x' } },
  { what: "change an entity's LPA notice period", route: 'api/accounting/vehicle-settings', method: 'PATCH', body: { callNoticeDays: 30 }, tool: 'set_entity_call_settings', input: { call_notice_days: 30 } },
  { what: 'approve or dismiss every review for one email', route: 'api/emails/[id]/reviews', method: 'POST', tool: 'resolve_email_reviews' },
  { what: 'download the statement workpapers', route: 'api/accounting/statements/export', method: 'GET', tool: 'financial_statements_workbook' },
  { what: 'change waterfall terms', route: 'api/accounting/waterfall-terms', method: 'PUT', tool: 'set_waterfall_terms' },
  { what: 'delete a company', route: 'api/companies/[id]', method: 'DELETE', tool: 'delete_company' },
  { what: "read a company's notes", route: 'api/companies/[id]/notes', method: 'GET', tool: 'company_notes' },
  { what: 'edit their own note on a company', route: 'api/companies/[id]/notes/[noteId]', method: 'PATCH', tool: 'edit_company_note' },
  { what: 'delete a note on a company', route: 'api/companies/[id]/notes/[noteId]', method: 'DELETE', tool: 'delete_company_note' },
  { what: "read a company's AI summary", route: 'api/companies/[id]/summary', method: 'GET', tool: 'company_summary' },
  { what: "clear a company's AI summaries", route: 'api/companies/[id]/summary', method: 'DELETE', tool: 'clear_company_summary' },
  { what: 'add a KPI metric to a company', route: 'api/companies/[id]/metrics', method: 'POST', tool: 'add_company_metric' },
  { what: 'edit a KPI metric definition', route: 'api/metrics/[id]', method: 'PATCH', tool: 'update_company_metric' },
  { what: 'delete a KPI metric definition', route: 'api/metrics/[id]', method: 'DELETE', tool: 'delete_company_metric' },
  { what: 'change an LP\'s record', route: 'api/lps/entities/profile', method: 'PATCH', tool: 'lp_update_profile' },
  { what: 'give an advisor portal access', route: 'api/lps/authorized-users', method: 'POST', tool: 'lp_authorized_user_add', handlerAdminOnly: true },
  { what: 'issue a capital call', route: 'api/accounting/capital-calls', method: 'POST', body: { action: 'issue' }, tool: 'issue_capital_call' },
  { what: 'declare a distribution', route: 'api/accounting/distributions', method: 'POST', body: { action: 'declare' }, tool: 'declare_distribution' },
  { what: 'publish and email call notices', route: 'api/accounting/notices/publish', method: 'POST', body: { kind: 'capital_call', email: { delivery: 'attachment' } }, tool: 'publish_call_notices' },
  // Not paired: preview_call_receipts is a read (lp_relations read), while the web's receipt preview
  // rides the write route's POST. It shows what lp_capital_calls and the delivery log already do.
  { what: 'send call receipts', route: 'api/accounting/notices/receipt', method: 'POST', tool: 'send_call_receipts' },
  { what: 'publish capital account statements', route: 'api/accounting/lp-statement/publish', method: 'POST', tool: 'publish_lp_statements' },
  { what: 'sign off a distribution', route: 'api/accounting/distributions', method: 'POST', body: { action: 'sign_off' }, tool: 'distribution_sign_off' },
  { what: 'check the administrator\'s distribution file', route: 'api/accounting/distributions', method: 'POST', body: { action: 'admin_check' }, tool: 'distribution_admin_check' },
  { what: 'void a distribution', route: 'api/accounting/distributions', method: 'POST', body: { action: 'void' }, tool: 'void_distribution' },
  { what: 'ask LPs for bank details', route: 'api/lps/wire-instructions/request', method: 'POST', tool: 'request_bank_details' },
  { what: 'add a commitment', route: 'api/accounting/commitments', method: 'POST', tool: 'lp_record_commitment' },
  { what: 'add an LP investor', route: 'api/lps/investors', method: 'POST', tool: 'lp_create_investor', handlerAdminOnly: true },
  { what: 'delete LP positions', route: 'api/accounting/positions', method: 'DELETE', tool: 'delete_lp_positions' },
  { what: 'announce to LPs', route: 'api/lps/announce', method: 'POST', tool: 'lp_announce' },
  { what: 'remove a team member', route: 'api/settings/members/[id]', method: 'DELETE', tool: 'remove_member' },
  { what: 'see LP change requests', route: 'api/lps/change-requests', method: 'GET', tool: 'lp_change_requests' },
  { what: 'reprocess a saved company update', route: 'api/emails/[id]/reprocess', method: 'POST', tool: 'reprocess_company_update' },
  { what: 'decide an LP change request', route: 'api/lps/change-requests', method: 'POST', body: { decision: 'reject' }, tool: 'lp_change_request_decide' },
  { what: "read a tax year's state", route: 'api/accounting/tax-year', method: 'GET', tool: 'tax_year_status' },
  { what: 'close a tax year', route: 'api/accounting/tax-year', method: 'POST', body: { action: 'close' }, tool: 'close_tax_year' },
  { what: 'reopen a tax year', route: 'api/accounting/tax-year', method: 'POST', body: { action: 'reopen' }, tool: 'reopen_tax_year' },
  { what: 'read K-1 packages', route: 'api/accounting/k1-packages', method: 'GET', tool: 'k_one_packages' },
  { what: 'generate a K-1 package', route: 'api/accounting/k1-packages', method: 'POST', body: { action: 'generate' }, tool: 'generate_k_one_package' },
  { what: 'finalize a K-1 package', route: 'api/accounting/k1-packages', method: 'POST', body: { action: 'finalize' }, tool: 'finalize_k_one_package' },
  { what: 'amend a K-1 package', route: 'api/accounting/k1-packages', method: 'POST', body: { action: 'amend' }, tool: 'amend_k_one_package' },
  { what: 'read a K-1 delivery plan', route: 'api/accounting/k1-deliveries', method: 'GET', tool: 'k_one_delivery_plan' },
  { what: 'record e-K-1 consent', route: 'api/accounting/k1-deliveries', method: 'POST', body: { action: 'consent' }, tool: 'record_k_one_consent' },
  { what: 'deliver a K-1', route: 'api/accounting/k1-deliveries', method: 'POST', body: { action: 'deliver' }, tool: 'deliver_k_one' },
  { what: 'read the state tax worklist', route: 'api/accounting/state-worklist', method: 'GET', tool: 'state_tax_worklist' },
  { what: "read partners' tax forms", route: 'api/accounting/tax-forms', method: 'GET', tool: 'tax_forms' },
  { what: 'read realized gains', route: 'api/accounting/realized-gains', method: 'GET', tool: 'realized_gains' },
  { what: 'read the LP inbox', route: 'api/lps/messages', method: 'GET', tool: 'lp_messages' },
  { what: "reply to an LP's message", route: 'api/lps/messages', method: 'POST', tool: 'lp_message_reply' },
  { what: "mark an LP's message", route: 'api/lps/messages', method: 'PATCH', tool: 'lp_message_status' },
  { what: 'read LP onboarding', route: 'api/lps/onboarding', method: 'GET', tool: 'lp_onboarding' },
  { what: 'review an onboarding item', route: 'api/lps/onboarding', method: 'PATCH', tool: 'lp_onboarding_review' },
  { what: 'set required onboarding documents', route: 'api/lps/onboarding', method: 'PUT', tool: 'lp_onboarding_set_kinds' },
  { what: 'ask LPs for onboarding documents', route: 'api/lps/onboarding/request', method: 'POST', tool: 'lp_onboarding_request' },
  { what: 'share the live LP report', route: 'api/lps/live-report/share', method: 'POST', tool: 'lp_share_live_report' },
  { what: 'read the live report header and footer', route: 'api/lps/live-settings', method: 'GET', tool: 'lp_live_report_settings' },
  { what: 'change the live report header and footer', route: 'api/lps/live-settings', method: 'PUT', tool: 'set_lp_live_report_settings' },
  { what: 'read LP documents', route: 'api/lps/documents', method: 'GET', tool: 'lp_documents' },
  { what: 'delete an LP document', route: 'api/lps/documents', method: 'DELETE', tool: 'lp_delete_document' },
  { what: 'read GP economics', route: 'api/accounting/gp-economics', method: 'GET', tool: 'gp_economics' },
  { what: "set a GP member's weights", route: 'api/accounting/gp-economics', method: 'PUT', tool: 'set_gp_member_weights' },
  { what: 'link a carry payment', route: 'api/accounting/gp-economics', method: 'PUT', tool: 'link_carry_payment' },
  { what: 'record a carry payment', route: 'api/accounting/gp-economics', method: 'POST', tool: 'record_carry_payment' },
  { what: 'delete a carry payment', route: 'api/accounting/gp-economics', method: 'DELETE', tool: 'delete_carry_payment' },
  { what: 'read carry escrow', route: 'api/accounting/carry-escrow', method: 'GET', tool: 'carry_escrow' },
  { what: 'record carry escrow', route: 'api/accounting/carry-escrow', method: 'POST', tool: 'record_carry_escrow' },
  { what: 'delete carry escrow', route: 'api/accounting/carry-escrow', method: 'DELETE', tool: 'delete_carry_escrow' },
  { what: 'read portfolio-company fees', route: 'api/accounting/portfolio-fees', method: 'GET', tool: 'portfolio_fees' },
  { what: 'record a portfolio-company fee', route: 'api/accounting/portfolio-fees', method: 'POST', tool: 'record_portfolio_fee' },
  { what: 'delete a portfolio-company fee', route: 'api/accounting/portfolio-fees', method: 'DELETE', tool: 'delete_portfolio_fee' },
  { what: 'read vendors', route: 'api/accounting/vendors', method: 'GET', tool: 'vendors' },
  { what: 'add a vendor', route: 'api/accounting/vendors', method: 'POST', tool: 'save_vendor' },
  { what: 'edit a vendor', route: 'api/accounting/vendors', method: 'PATCH', tool: 'update_vendor' },
  { what: 'read the 1099 worksheet', route: 'api/accounting/vendor-payments', method: 'GET', tool: 'vendor_payments' },
  { what: 'rename or hide an account', route: 'api/accounting/chart', method: 'PATCH', tool: 'update_account' },
  { what: 'read the management company overview', route: 'api/manco/overview', method: 'GET', tool: 'manco_overview' },
  { what: 'read intercompany charges', route: 'api/manco/intercompany', method: 'GET', tool: 'intercompany_charges' },
  { what: 'record an intercompany charge', route: 'api/manco/intercompany', method: 'POST', body: { action: 'charge' }, tool: 'record_intercompany_charge' },
  { what: 'settle an intercompany charge', route: 'api/manco/intercompany', method: 'POST', body: { action: 'settle' }, tool: 'settle_intercompany_charge' },
  { what: 'read deal-by-deal carry', route: 'api/accounting/deal-carry', method: 'GET', tool: 'deal_carry' },
  { what: 'read LP closings', route: 'api/accounting/closings', method: 'GET', tool: 'lp_closings' },
  { what: 'add an LP closing', route: 'api/accounting/closings', method: 'POST', tool: 'add_lp_closing' },
  { what: 'change an LP closing', route: 'api/accounting/closings', method: 'PATCH', tool: 'update_lp_closing' },
  { what: 'delete an LP closing', route: 'api/accounting/closings', method: 'DELETE', tool: 'delete_lp_closing' },
]

/** The web door: the proxy's gate (ROUTE_DOMAINS, then ADMIN_ONLY_ROUTES), then the handler's own checks. */
function web(access: AccessContext, p: Pair): boolean {
  const entry = ROUTE_DOMAINS[p.route]
  const level = requiredLevel(entry, p.method)
  if (level !== 'any' && !hasAccess(access, entry.domain, level, entry.feature)) return false
  if (access.role !== 'admin' && (adminOnlyRule(p.route, p.method, p.body ?? {}) || p.handlerAdminOnly)) return false
  // Past a `propose` gate, the journal's handler decides what a proposer may do.
  if (level === 'propose' && isProposer(access)) return p.proposer === 'allowed'
  // A read-only demo changes nothing, whatever a route's level.
  if (access.role === 'viewer' && level !== 'read') return false
  return true
}

/** The REST agent API: authorizeToolUse, then the dispatcher's admin-only refusal for a script key. */
function api(access: AccessContext, p: Pair): boolean {
  const tool = getTool(p.tool)!
  const input = p.input ?? p.body ?? {}
  const key = scriptKey(access)
  if (authorizeToolUse(tool.scope, key, access, accessDomainForCall(tool, input), accessFeatureFor(tool), tool.proposable === true)) return false
  if (tool.scope === 'write' && adminOnlyRefusal(tool, input, key)) return false
  if (stagedForAdmin(tool.stagesAs, access)) return false
  if (tool.scope === 'write' && access.role === 'viewer') return false
  return true
}

/**
 * A tool that always stages as a pending action (stagesAs) is done when it is approved, and
 * ADMIN_ONLY_ACTIONS says who may approve it. A member staging one has asked, not done it.
 */
function stagedForAdmin(stagesAs: string | undefined, access: AccessContext): boolean {
  return !!stagesAs && !!ADMIN_ONLY_ACTIONS[stagesAs] && access.role !== 'admin'
}

/** MCP: authorizeMcpTool, then the same admin-only refusal. */
function mcp(access: AccessContext, p: Pair): boolean {
  const tool = MCP_TOOLS.find(t => t.name === p.tool)!
  const input = p.input ?? p.body ?? {}
  const key = scriptKey(access)
  if (authorizeMcpTool(tool, key, access, input)) return false
  if (tool.scope === 'write' && adminOnlyRefusal(getTool(p.tool)!, input, key)) return false
  if (stagedForAdmin(getTool(p.tool)!.stagesAs, access)) return false
  if (tool.scope === 'write' && access.role === 'viewer') return false
  return true
}

describe('the three doors agree', () => {
  it('pairs only routes and tools that exist', () => {
    for (const p of PAIRS) {
      expect(ROUTE_DOMAINS[p.route], p.route).toBeDefined()
      expect(getTool(p.tool), p.tool).toBeDefined()
      expect(MCP_TOOLS.some(t => t.name === p.tool), `${p.tool} on MCP`).toBe(true)
    }
  })

  for (const [who, access] of PEOPLE) {
    it(`give the ${who} the same answer on the web, MCP and the API`, () => {
      const disagreements = PAIRS
        .map(p => ({ what: p.what, web: web(access, p), mcp: mcp(access, p), api: api(access, p) }))
        .filter(r => r.web !== r.mcp || r.web !== r.api)
      expect(disagreements, `${who}: ${JSON.stringify(disagreements, null, 2)}`).toEqual([])
    })
  }

  it('let a proposer propose, edit and withdraw their own proposals on every door, and nothing else that changes the books', () => {
    const auditor = PEOPLE.find(([w]) => w === 'Auditor preset')![1]
    const allowed = PAIRS.filter(p => p.route === 'api/accounting/journal' && p.method !== 'GET' && web(auditor, p)).map(p => p.tool)
    expect(allowed.sort()).toEqual(['edit_draft_entry', 'post_entry', 'withdraw_proposal'])
  })

  for (const [who, access] of PEOPLE) {
    it(`show the ${who} the same tools on MCP and the API`, () => {
      const onMcp = new Set(listableTools(access).map(t => t.name))
      // The API lists AGENT_TOOLS through the same rule (app/api/agent/route.ts GET). MCP adds its
      // own approval, dashboard and gateway tools, which the API has no twin for.
      const shared = AGENT_TOOLS.filter(t => MCP_TOOLS.some(m => m.name === t.name))
      const mismatched = shared.filter(t => onMcp.has(t.name) !== (isToolOffered(t) && toolListedFor(access, t))).map(t => t.name)
      expect(mismatched, who).toEqual([])
    })
  }
})
