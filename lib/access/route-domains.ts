// Which domain every API route belongs to, and what it takes to call it.
//
// This registry is the mechanism that makes access control hold. Before it, 137 of 263 routes
// checked only "are you in this fund" and never looked at role — not by decision, but because
// nothing made them. A declarative map plus the coverage test in route-domains.test.ts means a new
// route cannot ship without an answer: it is either mapped to a domain, or explicitly listed as
// ungated WITH A REASON. Discipline didn't hold this; the test does.
//
// See plans/plan-access-control.md.

import type { Domain } from './domains'
import type { AccessLevel } from './effective'
import type { FeatureKey } from '@/lib/types/features'

export type Method = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * What a route can require. `none` is deliberately absent — a route requiring no access is an
 * ungated route, and those live in UNGATED_ROUTES with a reason.
 *
 * `any` = any member of the fund, no domain grant needed. The escape hatch, for routes that serve
 * a user their OWN data (their theme, their conversations) or that gate internally per domain (the
 * Analyst). Every use carries a comment saying which. It is not a synonym for "unimportant".
 */
export type RouteLevel = Exclude<AccessLevel, 'none'> | 'any'

export interface RouteAccess {
  domain: Domain
  /** Overrides the domain's primary switch — for domains spanning several feature keys. */
  feature?: FeatureKey
  /**
   * What the route needs. Omitted = derived from the method: GET/HEAD read, everything else write.
   * Set it where the method lies (a POST that only queries) or where reads and writes differ.
   */
  level?: RouteLevel | Partial<Record<Method, RouteLevel>>
}

/** Reads are reads; anything else changes something. Overridable per route above. */
export function requiredLevel(entry: RouteAccess, method: string): RouteLevel {
  const m = method.toUpperCase() as Method
  if (entry.level && typeof entry.level === 'object') {
    return entry.level[m] ?? defaultForMethod(m)
  }
  return entry.level ?? defaultForMethod(m)
}

function defaultForMethod(m: Method): RouteLevel {
  return m === 'GET' || m === 'HEAD' ? 'read' : 'write'
}

export const ROUTE_DOMAINS: Record<string, RouteAccess> = {
  // ── Fund accounting ────────────────────────────────────────────────────────
  'api/accounting/allocation-terms': { domain: 'accounting' },
  'api/accounting/assistant': { domain: 'accounting' },
  'api/accounting/bank': { domain: 'accounting' },
  'api/accounting/bank/auto-match': { domain: 'accounting' },
  'api/accounting/bank/categorize': { domain: 'accounting' },
  'api/accounting/bank/duplicates': { domain: 'accounting' },
  'api/accounting/bank/firm': { domain: 'accounting' },
  'api/accounting/bank/import': { domain: 'accounting' },
  'api/accounting/bank/match': { domain: 'accounting' },
  'api/accounting/bank/reconcile': { domain: 'accounting' },
  'api/accounting/bootstrap': { domain: 'accounting' },
  'api/accounting/chart': { domain: 'accounting' },
  'api/accounting/cutover': { domain: 'accounting' },
  'api/accounting/turn-on': { domain: 'accounting' },
  'api/accounting/investment-bank-match': { domain: 'accounting' },
  // GET reads the plan, PUT writes it — `requiredLevel` derives read/write from the method.
  'api/accounting/construction': { domain: 'accounting' },
  // Forecast (plans/plan-budget-forecast.md). Each route file is its own key. The service
  // re-checks accounting at the operation's level (forecast has no feature switch of its own since
  // 20261010400000 — it is part of accounting) and the management_company grant for a manco
  // vehicle, so MCP and the Analyst get the same answer without this boundary.
  'api/accounting/forecast': { domain: 'accounting' },
  'api/accounting/forecast/[id]': { domain: 'accounting' },
  'api/accounting/forecast/[id]/publish': { domain: 'accounting' },
  'api/accounting/forecast/series': { domain: 'accounting' },
  'api/accounting/forecast/returns': { domain: 'accounting' },
  'api/accounting/forecast/export': { domain: 'accounting' },
  'api/accounting/forecast/variance': { domain: 'accounting' },
  'api/accounting/forecast/fee-links': { domain: 'accounting' },
  'api/accounting/fund-economics': { domain: 'accounting' },
  'api/accounting/firm/periods': { domain: 'accounting' },
  'api/accounting/firm/drafts': { domain: 'accounting' },
  'api/accounting/firm/holdings': { domain: 'accounting' },
  'api/accounting/firm/family': { domain: 'accounting' },
  // One vehicle's LP-only performance (fund-level totals, no partner names) — the same figures
  // as fund-economics, laid out as the quarterly report. The PDF is that report serialized.
  'api/accounting/fund-performance': { domain: 'accounting' },
  'api/accounting/fund-performance/pdf': { domain: 'accounting' },
  'api/accounting/ilpa/performance': { domain: 'accounting' },
  // QuickBooks migration. `mapping/discover` is its own route file and therefore needs its
  // own entry — route-domains.test.ts matches on the route path, not on a prefix.
  'api/accounting/quickbooks/parse': { domain: 'accounting' },
  'api/accounting/quickbooks/mapping': { domain: 'accounting' },
  'api/accounting/quickbooks/mapping/discover': { domain: 'accounting' },
  'api/accounting/quickbooks/import': { domain: 'accounting' },
  'api/accounting/quickbooks/tie-out': { domain: 'accounting' },
  'api/accounting/fund-timeseries': { domain: 'accounting' },
  'api/accounting/investments': { domain: 'accounting' },
  // Proposers (the `propose` level) create, edit and withdraw their own draft proposals here; the
  // handler holds them to that (lib/accounting/proposals.ts). Everything else on the route is write.
  'api/accounting/journal': { domain: 'accounting', level: { POST: 'propose', PUT: 'propose', PATCH: 'propose' } },
  'api/accounting/journal/bulk-post': { domain: 'accounting' },
  'api/accounting/journal/bulk-void': { domain: 'accounting' },
  // The journal as a file (CSV, Excel, or QuickBooks' Journal layout) — a read of the same rows.
  'api/accounting/journal/export': { domain: 'accounting' },
  'api/accounting/chart/export': { domain: 'accounting' },
  'api/accounting/attribute-lp-capital': { domain: 'accounting' },
  // The standard entries (fee, expense, gain, distribution, carry) from their inputs —
  // the agent's allocation tool, reachable from the journal's New entry menu. POST → write.
  'api/accounting/allocation': { domain: 'accounting' },
  'api/accounting/fee-schedule': { domain: 'accounting' },
  'api/accounting/fee-periods': { domain: 'accounting' },
  'api/accounting/fee-periods/invoice': { domain: 'accounting' },
  'api/accounting/recurring-entries': { domain: 'accounting' },
  'api/accounting/portfolio-fees': { domain: 'accounting' },
  // The account register: the same posted ledger the statements read, one account at a time.
  'api/accounting/ledger': { domain: 'accounting' },
  // The general ledger as a file (CSV or Excel) — every account's register, or one account's.
  'api/accounting/ledger/export': { domain: 'accounting' },
  'api/accounting/ledger-text': { domain: 'accounting' },
  'api/accounting/opening-balances': { domain: 'accounting' },
  'api/accounting/periods': { domain: 'accounting' },
  // The books' audit trail. Partner and carry events are filtered in the handler (lib/audit/read.ts).
  'api/accounting/audit-log': { domain: 'accounting', level: 'read' },
  // A close's reproducibility bundle. It holds every partner's capital and the carry, so the
  // handler also requires lp_capital and gp_economics (lib/accounting/close-bundle.ts).
  'api/accounting/close-bundle': { domain: 'accounting', level: 'read' },

  'api/accounting/statements': { domain: 'accounting' },
  // The Excel workpaper export ships the exact same computed package as the statements
  // route, so it carries the same domain (accounting implies lp_capital via DOMAIN_META).
  'api/accounting/statements/export': { domain: 'accounting' },
  'api/accounting/statements/pdf': { domain: 'accounting' },
  // Realized gains by lot — the Schedule D input; fund-level, no per-partner figure in it.
  'api/accounting/realized-gains': { domain: 'accounting' },
  // Vendors (the payee dimension) and cash paid per vendor — the 1099 worksheet.
  'api/accounting/vendors': { domain: 'accounting' },
  // Receipts, the partnership-expense tag and the quarterly invoices. Each handler also resolves the
  // entity through resolveGroupOr400, so a management company's side needs management_company too.
  'api/accounting/receipts': { domain: 'accounting' },
  'api/accounting/receipts/[id]': { domain: 'accounting' },
  'api/accounting/partnership-invoices': { domain: 'accounting' },
  'api/accounting/partnership-invoices/[id]/pdf': { domain: 'accounting' },
  'api/accounting/vendor-payments': { domain: 'accounting' },
  // Every entity's books at a glance: closed through, trial balance, drafts, unmatched bank rows.
  // Management companies appear only for a caller holding that grant — checked in the handler.
  'api/accounting/firm': { domain: 'accounting' },
  // The year's preparer bundle. `accounting` opens it; the K-1 workbook inside is added only
  // after refuseWithoutCarryAccess passes in the handler, since a K-1 package contains the carry.
  'api/accounting/tax-package': { domain: 'accounting' },
  'api/accounting/status': { domain: 'accounting' },
  'api/accounting/vehicles': { domain: 'accounting' },
  'api/accounting/vehicle-index': { domain: 'accounting' },
  'api/accounting/vehicle-settings': { domain: 'accounting' },
  'api/accounting/vehicle-gp-links': { domain: 'accounting' },
  'api/vehicles': { domain: 'accounting' },

  // ── Management company ─────────────────────────────────────────────────────
  // The firm's own operating entity, on its own books. A separate domain from `accounting`
  // because a manco ledger carries firm payroll and partner compensation, and — unlike a K-1,
  // which is derived from the capital accounts — none of it is legible from the fund's books.
  // See DOMAIN_META.management_company.
  //
  // These four routes are the section's own. The shared ledger routes above (journal, bank,
  // statements, chart, periods) can ALSO serve a management company, and there the grant is
  // decided by the vehicle rather than the route: `resolveGroupOr400` refuses a manco to a caller
  // who holds only `accounting`. That is the one place in this registry where the mapping below is
  // a floor rather than the whole answer — see lib/accounting/vehicle-domain.ts.
  'api/manco/vehicles': { domain: 'management_company' },
  'api/manco/overview': { domain: 'management_company' },
  'api/manco/setup': { domain: 'management_company' },
  'api/manco/intercompany': { domain: 'management_company' },

  // ── GP economics — the carve-out. These used to sit behind the single `accounting` key,
  //    so anyone who could reconcile the bank could read the partners' carry.
  'api/accounting/deal-carry': { domain: 'gp_economics' },
  'api/accounting/gp-economics': { domain: 'gp_economics' },
  'api/accounting/waterfall-terms': { domain: 'gp_economics' },
  // Carried interest held in a third-party escrow (lib/accounting/carry-escrow.ts).
  'api/accounting/carry-escrow': { domain: 'gp_economics' },

  // ── LP capital: identities, commitments, capital accounts ──────────────────
  'api/accounting/capital-accounts': { domain: 'lp_capital' },
  'api/accounting/settlements': { domain: 'lp_capital' },
  'api/accounting/capital-calls': { domain: 'lp_capital' },
  'api/accounting/credit-facilities': { domain: 'lp_capital' },
  // Capital calls proposed before they are issued: each LP's proposed share. Approving one issues
  // the call, so it is admin-only (lib/access/admin-only.ts).
  'api/accounting/proposed-calls': { domain: 'lp_capital' },
  'api/accounting/proposed-calls/pdf': { domain: 'lp_capital' },
  // The outbound mirror of capital-calls, and the same per-partner capital data.
  'api/accounting/distributions': { domain: 'lp_capital' },
  // A distribution's calculation as a workbook: the same data, as a file.
  'api/accounting/distributions/workbook': { domain: 'lp_capital' },
  'api/accounting/distributions/payouts': { domain: 'lp_capital' },
  'api/accounting/commitments': { domain: 'lp_capital' },
  'api/accounting/closings': { domain: 'lp_capital' },
  // ── Tax: its own area, so a preparer can do the tax work without changing the books ──
  // `tax` requires reading the books (DOMAIN_META.tax.requires), and reading the books confers LP
  // capital, so the per-partner payloads below (tax forms, K-1 lines, state allocations) are
  // covered by the same grant. Every route is gated on the `tax_reporting` switch, so a fund
  // keeping books but not issuing K-1s never sees any of it.
  //
  // Book-to-tax adjustments: fund-level difference amounts and the entries they post.
  'api/accounting/tax-adjustments': { domain: 'tax', feature: 'tax_reporting' },
  // Tax forms: per partner (names, countries, TIN last-fours).
  'api/accounting/tax-forms': { domain: 'tax', feature: 'tax_reporting' },
  // Per-partner K-1 lines AND gp_economics, checked in-handler (lib/tax/access.ts): one of the
  // partners is the GP, whose K-1 is the carry by another name, and box 20AH is the carry
  // recipient's recharacterised gain. The registry maps one domain; the payload straddles two; the
  // handler gates the second. Applies to k1-packages, its export and pdf, and state-worklist.
  // Finalizing and amending are admin-only (lib/access/admin-only.ts).
  'api/accounting/k1-packages': { domain: 'tax', feature: 'tax_reporting' },
  // Read-level: exporting reports what the package already holds, it does not generate.
  'api/accounting/k1-packages/export': { domain: 'tax', feature: 'tax_reporting', level: 'read' },
  // One partner's figures as a PDF, read-level.
  'api/accounting/k1-packages/pdf': { domain: 'tax', feature: 'tax_reporting', level: 'read' },
  // Furnishing, and the consent that makes electronic furnishing valid. Delivering is admin-only.
  'api/accounting/k1-deliveries': { domain: 'tax', feature: 'tax_reporting' },
  // Which states have partners, and how much was allocated to each.
  'api/accounting/state-worklist': { domain: 'tax', feature: 'tax_reporting', level: 'read' },
  // The tax book's lock. Reopening is admin-only.
  'api/accounting/tax-year': { domain: 'tax', feature: 'tax_reporting' },
  // Which underlying funds still owe us a K-1.
  'api/accounting/received-k1s': { domain: 'tax', feature: 'tax_reporting' },
  // One holding's recorded K-1 amounts by year, for the table on its page. Read only.
  'api/accounting/received-k1s/holding': { domain: 'tax', feature: 'tax_reporting', level: 'read' },
  'api/accounting/entities': { domain: 'lp_capital' },
  'api/accounting/lp-events': { domain: 'lp_capital' },
  'api/accounting/lp-events/import': { domain: 'lp_capital' },
  'api/accounting/lp-statement': { domain: 'lp_capital' },
  'api/accounting/lp-statement/pdf': { domain: 'lp_capital' },
  'api/accounting/lps': { domain: 'lp_capital' },
  // Returns each partner's ledger capital account WITH their name, to diff against the
  // administrator's figures. The `reconcile` tool is gated the same way.
  'api/accounting/reconciliation': { domain: 'lp_capital' },
  // Where each vehicle's administrator review stands for a quarter; reads only.
  'api/accounting/reconciliation/status': { domain: 'lp_capital', feature: 'lp_tracking', level: 'read' },
  'api/accounting/positions': { domain: 'lp_capital', feature: 'lp_tracking' },
  'api/accounting/positions/import': { domain: 'lp_capital', feature: 'lp_tracking' },
  'api/accounting/admin-figures': { domain: 'lp_capital', feature: 'lp_tracking' },
  // Statement review: per-LP capital, so lp_capital. Running the checks reports on figures and
  // changes none of them, so the POST is read level too (docs/spec/statement-review.md, Access).
  'api/accounting/statement-review': { domain: 'lp_capital', feature: 'lp_tracking', level: 'read' },
  // The reconciliation behind a quarterly LP letter: a run reads and changes no figures (read level,
  // like statement review); explaining a break and the vehicle's setting are writes.
  'api/accounting/letter-reconciliation': { domain: 'lp_capital', feature: 'lp_letters', level: 'read' },
  'api/accounting/letter-reconciliation/explain': { domain: 'lp_capital', feature: 'lp_letters' },
  'api/accounting/letter-reconciliation/settings': { domain: 'lp_capital', feature: 'lp_letters' },
  // The vehicle's review settings: reading them is read, saving them is a write.
  'api/accounting/statement-review/settings': { domain: 'lp_capital', feature: 'lp_tracking' },
  // A reviewer's status and note on a finding, and the period's sign-off: writes (the spec's Access).
  'api/accounting/statement-review/findings': { domain: 'lp_capital', feature: 'lp_tracking' },
  'api/accounting/statement-review/sign-off': { domain: 'lp_capital', feature: 'lp_tracking' },
  // The review as a PDF or Markdown: a read.
  'api/accounting/statement-review/export': { domain: 'lp_capital', feature: 'lp_tracking' },
  'api/lps/entities': { domain: 'lp_capital' },
  'api/lps/entities/profile': { domain: 'lp_capital' },
  'api/lps/wire-instructions': { domain: 'lp_capital' },
  'api/lps/wire-instructions/request': { domain: 'lp_capital' },
  // LPs' requests to change their record: read to see, write to decide (re-checked in the handler,
  // where an authorized-user request is also admin-only).
  'api/lps/change-requests': { domain: 'lp_capital' },
  // POSTs, but neither changes anything: read, like the report cards they export.
  'api/lps/export/excel': { domain: 'lp_capital', level: { POST: 'read' } },
  'api/lps/export/pdf': { domain: 'lp_capital', level: { POST: 'read' } },
  'api/lps/import': { domain: 'lp_capital' },
  'api/lps/investments': { domain: 'lp_capital' },
  'api/lps/investor-groups': { domain: 'lp_capital' },
  'api/lps/investors': { domain: 'lp_capital' },
  'api/lps/live-cards': { domain: 'lp_capital' },
  'api/lps/live-report': { domain: 'lp_capital' },
  'api/lps/live-settings': { domain: 'lp_capital' },
  'api/lps/snapshots': { domain: 'lp_capital' },
  'api/lps/snapshots/from-live': { domain: 'lp_capital' },
  'api/lps/vehicles': { domain: 'lp_capital' },

  // ── LP relations: what goes OUT to LPs, and the record of them reading it ──
  //    Sharing is the sensitive verb here, so the share routes sit here rather than with the
  //    capital data they happen to share.
  'api/accounting/lp-statement/publish': { domain: 'lp_relations', feature: 'lp_portal' },
  // Call and distribution notices go OUT to partners, same as a published statement.
  'api/accounting/notices/publish': { domain: 'lp_relations', feature: 'lp_portal' },
  // One partner's notice as publishing would render it, marked DRAFT: what an approver opens first.
  'api/accounting/notices/preview': { domain: 'lp_relations', feature: 'lp_portal' },
  // A receipt for a funded call line goes out the same way a notice does.
  'api/accounting/notices/receipt': { domain: 'lp_relations', feature: 'lp_portal' },
  // A notice in the ILPA Capital Call & Distribution Template layout, as a download. A read of the
  // register that sends nothing, so it sits with the capital data rather than with sharing.
  'api/accounting/notices/ilpa': { domain: 'lp_capital' },
  // One partner's quarterly ILPA Reporting Template: its capital statement, in ILPA's categories.
  'api/accounting/ilpa/reporting': { domain: 'lp_capital' },
  'api/lps/live-report/share': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/snapshots/[id]/share': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/authorized-users': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/documents': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/documents/upload-url': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/invites': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/invites/bulk': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/invites/resend': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding/request': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding/sort': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding/sort/confirm': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding/facts': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/onboarding/history': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/messages': { domain: 'lp_relations', feature: 'lp_portal' },
  // The delivery log: which LP was emailed which notice, statement, letter or document.
  'api/lps/deliveries': { domain: 'lp_relations', feature: 'lp_portal' },
  // A plain message to chosen LPs, with nothing attached: the same send path as a document.
  'api/lps/announce': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/send': { domain: 'lp_relations', feature: 'lp_portal' },
  // "View as LP" renders a NAMED investor's own capital position — commitment, paid-in,
  // distributions, NAV — and the statement PDF renders the whole thing. That is lp_capital data
  // wearing the portal's chrome, so it takes the lp_capital grant (still behind the lp_portal
  // switch). Gating it as lp_relations let anyone who merely sends LP letters read the register.
  'api/lps/preview': { domain: 'lp_capital', feature: 'lp_portal' },
  'api/lps/preview/document/[id]': { domain: 'lp_relations', feature: 'lp_portal' },
  'api/lps/preview/snapshot/[id]/pdf': { domain: 'lp_capital', feature: 'lp_portal' },
  'api/lp-activity': { domain: 'lp_relations', feature: 'lp_activity' },
  'api/lp-letters': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/charts': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/charts/[chartId]': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/charts/generate': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/export': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/generate': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/pull-google-doc': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/pull-word': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/review': { domain: 'lp_relations', feature: 'lp_letters' },
  // Verifying a letter logs the run and changes no letter: read level for the POST too.
  'api/lp-letters/[id]/verify': { domain: 'lp_relations', feature: 'lp_letters', level: 'read' },
  'api/lp-letters/[id]/sections/[sectionId]': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/share': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/[id]/sources': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/example': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/import': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/preview': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/profiles': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/profiles/seed': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/templates': { domain: 'lp_relations', feature: 'lp_letters' },
  'api/lp-letters/templates/[id]': { domain: 'lp_relations', feature: 'lp_letters' },

  // ── Portfolio ─────────────────────────────────────────────────────────────
  'api/companies': { domain: 'portfolio' },
  'api/companies/[id]': { domain: 'portfolio' },
  'api/companies/[id]/contacts': { domain: 'portfolio' },
  'api/companies/[id]/default-metrics': { domain: 'portfolio' },
  'api/companies/[id]/default-metrics/[defaultId]': { domain: 'portfolio' },
  'api/companies/[id]/documents': { domain: 'portfolio' },
  'api/companies/[id]/documents/[docId]': { domain: 'portfolio' },
  'api/companies/[id]/investments': { domain: 'portfolio', feature: 'investments' },
  'api/companies/[id]/investments/[txnId]': { domain: 'portfolio', feature: 'investments' },
  'api/companies/[id]/metrics': { domain: 'portfolio' },
  'api/companies/[id]/news': { domain: 'portfolio' },
  'api/companies/[id]/metrics/values': { domain: 'portfolio' },
  'api/companies/[id]/metrics/[metricId]/values': { domain: 'portfolio' },
  // Configured where the holding lives (plans/spec-ledger-one-writer.md §6): the price feed any
  // quoted holding marks from, including booking the quoted mark — which derives and posts like
  // any recorded mark. Per-entity parts are scoped in the handler (lib/portfolio/holding-route.ts).
  'api/companies/[id]/price-feed': { domain: 'portfolio', feature: 'investments' },
  'api/companies/[id]/wallets': { domain: 'portfolio', feature: 'investments' },
  // Wallet accounts and their ledger (lib/crypto-wallets): each wallet belongs to one entity and the
  // service scopes every row to the caller's entities; token mappings and groups are fund-wide and
  // need write on every entity. Phase 1 writes no books, so these sit with the holdings they report.
  'api/crypto/wallets': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/wallets/[id]/sync': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/wallets/[id]/import': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/wallets/[id]/statement': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/wallets/[id]/verify': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/ledger': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/tokens': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/groups': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/composition': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/posting': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/cutover': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/prices': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/marks': { domain: 'portfolio', feature: 'investments' },
  'api/crypto/stage': { domain: 'portfolio', feature: 'investments' },
  // An exchange account's API secret, like the history key below: admins.
  'api/crypto/wallets/[id]/credentials': { domain: 'admin' },
  // The history provider's API key: an integration key, like the others in Settings.
  'api/crypto/settings': { domain: 'admin' },
  'api/companies/[id]/summary': { domain: 'portfolio' },
  // Company Updates: the durable, searchable projection of portfolio-reporting email. Reads are the
  // company timeline, one update, one artifact's text/original file, portfolio search, and coverage
  // stats — all portfolio. Starting a backfill is a fund-wide reprocessing cost, so it is `admin`.
  'api/companies/[id]/updates': { domain: 'portfolio' },
  'api/company-updates/[id]': { domain: 'portfolio' },
  'api/company-updates/[id]/artifacts/[artifactId]': { domain: 'portfolio' },
  'api/company-updates/search': { domain: 'portfolio' },
  'api/company-updates/status': { domain: 'portfolio' },
  'api/company-updates/backfill': { domain: 'admin', level: { GET: 'read', POST: 'write' } },
  'api/dashboard/table-data': { domain: 'portfolio' },
  // The caller's own entity selection for the dashboard: read level for every method, because
  // saving how YOU view the portfolio changes nothing anyone else sees.
  'api/dashboard/entities': { domain: 'portfolio', level: 'read' },
  'api/default-metrics': { domain: 'portfolio' },
  'api/default-metrics/[id]': { domain: 'portfolio' },
  'api/default-metrics/apply': { domain: 'portfolio' },
  'api/import': { domain: 'portfolio', feature: 'imports' },
  'api/import/documents': { domain: 'portfolio', feature: 'imports' },
  'api/import/investments': { domain: 'portfolio', feature: 'imports' },
  'api/metric-values/[id]': { domain: 'portfolio' },
  'api/metrics/[id]': { domain: 'portfolio' },
  'api/portfolio/fund-cash-flows': { domain: 'portfolio' },
  'api/portfolio/fund-cash-flows/import': { domain: 'portfolio', feature: 'imports' },
  'api/portfolio/fund-group-config': { domain: 'portfolio' },
  // Fund-of-funds holdings and their register. Portfolio, not accounting: an underlying fund
  // is a holding, and confirming a register row posts through the same investments path.
  'api/portfolio/sheet': { domain: 'portfolio' },
  // Fund records: read on Records to list or open, write to file. The record's own area (which the
  // request names) is checked in the handler by lib/records/areas.ts, as the record tools do.
  'api/records': { domain: 'records' },
  // Audit (lib/audit-log): the automatic log of outside firms. Same grant and switch as the notes
  // filed into it; the handler narrows someone on an engagement to their own firm.
  'api/audit': { domain: 'records' },
  // Custom views (lib/custom-views): a member's own list, like a saved dashboard. Every block of a
  // view is checked against its dataset's gate and the caller's entities when it loads
  // (lib/custom-views/resolve.ts), so level 'any' only keeps non-members out.
  'api/views': { domain: 'portfolio', level: 'any' },
  'api/views/[id]': { domain: 'portfolio', level: 'any' },
  // The same view as a PDF or workbook, every block loaded as the caller (lib/custom-views/document.ts).
  'api/views/[id]/export': { domain: 'portfolio', level: 'any' },
  // The New view page's builder: the fund's model sees only the catalog's names, and the preview's
  // blocks are checked against the caller as they load.
  'api/views/draft': { domain: 'portfolio', level: 'any' },
  // Starter views: the catalog filtered to what the member can read, each block checked as it loads.
  'api/views/starters': { domain: 'portfolio', level: 'any' },
  'api/entities': { domain: 'portfolio', level: 'any' },
  // The sections every entity list renders in. Labels, not figures, read by lists in four domains;
  // the handler filters the entity assignments (and a scoped caller's groups) by canSeeVehicle.
  'api/vehicle-groups': { domain: 'portfolio', level: 'any' },
  // An entity's governing documents: anyone who can see the entity, whatever their domain grants —
  // the handlers check the entity (lib/entity-documents/http.ts). Level 'any' only keeps non-members
  // and switched-off funds out at the gate.
  'api/entities/[id]/documents': { domain: 'portfolio', level: 'any' },
  'api/entities/[id]/documents/upload-url': { domain: 'portfolio', level: 'any' },
  'api/entities/[id]/documents/[docId]': { domain: 'portfolio', level: 'any' },
  'api/entities/[id]/documents/[docId]/download': { domain: 'portfolio', level: 'any' },
  'api/portfolio/fund-holdings': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/fund-holdings/[id]': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/fund-holdings/[id]/events': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/fund-holdings/[id]/distributions/recalculate': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/fund-holdings/[id]/events/[eventId]': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/fund-holdings/[id]/nav': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/investments': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/cost-transfers': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/valuation-support': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/valuation-support/pack': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/valuations': { domain: 'portfolio', feature: 'investments' },
  'api/portfolio/news': { domain: 'portfolio' },
  'api/portfolio/news/[itemId]': { domain: 'portfolio' },
  'api/requests': { domain: 'portfolio', feature: 'asks' },
  'api/requests/responses': { domain: 'portfolio', feature: 'asks' },
  'api/requests/send': { domain: 'portfolio', feature: 'asks' },
  'api/requests/followups': { domain: 'portfolio', feature: 'asks' },
  'api/requests/completeness': { domain: 'portfolio', feature: 'asks' },
  'api/requests/followups/send': { domain: 'portfolio', feature: 'asks' },
  'api/review': { domain: 'portfolio' },
  'api/review/[id]/resolve': { domain: 'portfolio' },

  // The inbound mailbox. Portfolio, not deal flow: an inbound email is intake substrate — it is
  // where a portfolio update arrives, where the metric extraction that fills the review queue
  // happens, and only sometimes a deal. Filing the whole mailbox under `dealflow` meant a fund
  // running Portfolio Reporting alone (deals is off by default) got a review queue it could not
  // act on: the email modal 403'd on its first fetch and there was no Inbound page to reprocess
  // from. PRODUCT_META already draws the line this way — Portfolio Reporting owns "inbound
  // updates", Investment Workflow owns "inbound DEAL intake".
  //
  // Promoting an email INTO a deal or a diligence data room is the deal-flow act, and stays gated
  // on the destination: see accept-to-diligence below, and the in-handler check on reroute.
  //
  // Every mailbox route also answers to the `inbound` switch, so an admin who makes the Inbound
  // page "Admins only" closes the mailbox's API and its MCP tools (inbox_*) with it, not just the
  // link. The review queue (api/review) and the company updates filed from the mail stay plain
  // portfolio.
  'api/emails': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/[id]': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/[id]/attachment/[index]': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/[id]/attachments': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/[id]/reprocess': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/[id]/reviews': { domain: 'portfolio', feature: 'inbound' },
  'api/emails/save-to-drive': { domain: 'portfolio', feature: 'inbound' },
  // Rerouting to 'reporting' / 'interactions' / 'audit' is portfolio work; rerouting to 'deals'
  // creates a deal, so the handler requires `dealflow` for that target specifically. One domain
  // per entry is the minimum to CALL the route — the payload that straddles domains is gated
  // inside it.
  'api/emails/[id]/reroute': { domain: 'portfolio', feature: 'inbound' },

  // ── Relationships: candid internal commentary ──────────────────────────────
  'api/companies/[id]/interactions': { domain: 'relationships', feature: 'interactions' },
  'api/companies/[id]/notes': { domain: 'relationships', feature: 'notes' },
  'api/companies/[id]/notes/[noteId]': { domain: 'relationships', feature: 'notes' },
  'api/dashboard/notes': { domain: 'relationships', feature: 'notes' },
  'api/dashboard/notes/[noteId]': { domain: 'relationships', feature: 'notes' },
  'api/interactions': { domain: 'relationships', feature: 'interactions' },
  'api/notes': { domain: 'relationships', feature: 'notes' },
  'api/notes/members': { domain: 'relationships', feature: 'notes' },
  'api/notes/entities': { domain: 'relationships', feature: 'notes', level: 'read' },
  // Marking a note read is the reader's own state, not a note edit.
  'api/notes/mark-read': { domain: 'relationships', feature: 'notes', level: 'read' },

  // ── Deal flow ─────────────────────────────────────────────────────────────
  'api/deals': { domain: 'dealflow' },
  'api/deals/[id]': { domain: 'dealflow' },
  'api/deals/[id]/regenerate': { domain: 'dealflow' },
  'api/deals/[id]/research': { domain: 'dealflow' },
  'api/deals/[id]/screen': { domain: 'dealflow' },
  'api/deals/[id]/affinity': { domain: 'dealflow' },
  'api/deals/manual': { domain: 'dealflow' },
  'api/deals/preview': { domain: 'dealflow' },
  'api/known-referrers': { domain: 'dealflow' },
  'api/known-referrers/[id]': { domain: 'dealflow' },

  // ── Diligence ─────────────────────────────────────────────────────────────
  // These two promote INTO diligence, so they're gated on the destination — the more sensitive of
  // the two domains they touch.
  'api/deals/[id]/promote-to-diligence': { domain: 'diligence' },
  'api/emails/[id]/accept-to-diligence': { domain: 'diligence' },
  'api/diligence': { domain: 'diligence' },
  'api/diligence/[id]': { domain: 'diligence' },
  'api/diligence/[id]/affinity': { domain: 'diligence' },
  'api/diligence/[id]/agent/checklist-assessment': { domain: 'diligence' },
  'api/diligence/[id]/agent/draft': { domain: 'diligence' },
  'api/diligence/[id]/agent/ingest': { domain: 'diligence' },
  'api/diligence/[id]/agent/qa/add-question': { domain: 'diligence' },
  'api/diligence/[id]/agent/qa/entry': { domain: 'diligence' },
  'api/diligence/[id]/agent/qa/finish': { domain: 'diligence' },
  'api/diligence/[id]/agent/qa/next-batch': { domain: 'diligence' },
  'api/diligence/[id]/agent/qa/respond': { domain: 'diligence' },
  'api/diligence/[id]/agent/render': { domain: 'diligence' },
  'api/diligence/[id]/agent/research': { domain: 'diligence' },
  'api/diligence/[id]/agent/score': { domain: 'diligence' },
  'api/diligence/[id]/agent/start': { domain: 'diligence' },
  'api/diligence/[id]/agent/status': { domain: 'diligence' },
  'api/diligence/[id]/rounds': { domain: 'diligence' },
  'api/diligence/[id]/rounds/[roundId]': { domain: 'diligence' },
  'api/diligence/[id]/agent/transcribe': { domain: 'diligence' },
  'api/diligence/[id]/attention': { domain: 'diligence' },
  'api/diligence/[id]/attention/[itemId]': { domain: 'diligence' },
  'api/diligence/[id]/checklist': { domain: 'diligence' },
  'api/diligence/[id]/documents': { domain: 'diligence' },
  'api/diligence/[id]/documents/[docId]': { domain: 'diligence' },
  'api/diligence/[id]/documents/drive-files': { domain: 'diligence' },
  'api/diligence/[id]/documents/from-affinity': { domain: 'diligence' },
  'api/diligence/[id]/documents/from-specter': { domain: 'diligence' },
  'api/diligence/[id]/documents/from-drive': { domain: 'diligence' },
  'api/diligence/[id]/documents/upload-url': { domain: 'diligence' },
  'api/diligence/[id]/drafts': { domain: 'diligence' },
  'api/diligence/[id]/drafts/[draftId]': { domain: 'diligence' },
  'api/diligence/[id]/drafts/[draftId]/finalize': { domain: 'diligence' },
  'api/diligence/[id]/email-intake': { domain: 'diligence' },
  'api/diligence/[id]/memo-config': { domain: 'diligence' },
  'api/diligence/[id]/notes': { domain: 'diligence' },
  'api/diligence/[id]/notes/[noteId]': { domain: 'diligence' },
  // The Q&A chat reads evidence and answers; it doesn't change the deal.
  'api/diligence/[id]/qa-chat': { domain: 'diligence', level: { GET: 'read', POST: 'read', DELETE: 'write' } },
  'api/diligence/[id]/usage': { domain: 'diligence' },
  'api/diligence/analytics': { domain: 'diligence' },
  'api/diligence/checklist-template': { domain: 'diligence' },
  'api/diligence/inbox': { domain: 'diligence' },
  'api/diligence/memo-presets': { domain: 'diligence' },
  'api/diligence/memo-presets/[presetId]': { domain: 'diligence' },
  'api/diligence/prompts': { domain: 'diligence' },
  'api/diligence/memo-design': { domain: 'diligence' },
  'api/diligence/[id]/drafts/import': { domain: 'diligence' },
  // The memo agent's firm-wide configuration: house style, schemas, defaults.
  'api/firm/memo-agent-defaults': { domain: 'diligence' },
  'api/firm/schemas': { domain: 'diligence' },
  'api/firm/schemas/[name]': { domain: 'diligence' },
  'api/firm/schemas/[name]/history': { domain: 'diligence' },
  'api/firm/schemas/[name]/rollback': { domain: 'diligence' },
  'api/firm/style-anchors': { domain: 'diligence' },
  'api/firm/style-anchors/[id]': { domain: 'diligence' },
  'api/firm/style-anchors/upload-url': { domain: 'diligence' },
  'api/firm/memo-voice': { domain: 'diligence' },

  // ── Compliance ────────────────────────────────────────────────────────────
  'api/compliance': { domain: 'compliance' },
  'api/compliance/links': { domain: 'compliance' },
  'api/compliance/profile': { domain: 'compliance' },
  'api/compliance/settings': { domain: 'compliance' },

  // ── Administration ────────────────────────────────────────────────────────
  'api/settings/deal-research': { domain: 'admin' },
  'api/settings/deal-screening-skill': { domain: 'admin' },
  'api/settings/deal-intake-sources': { domain: 'admin' },
  'api/settings/affinity-write-back': { domain: 'admin' },
  'api/settings/deal-submission-token': { domain: 'admin' },
  'api/settings/drive': { domain: 'admin' },
  'api/settings/drive/folders': { domain: 'admin' },
  'api/auth/google': { domain: 'admin' },
  'api/auth/google/callback': { domain: 'admin' },
  'api/auth/microsoft': { domain: 'admin' },
  'api/auth/microsoft/callback': { domain: 'admin' },
  'api/settings/outlook': { domain: 'admin' },
  'api/settings/slack': { domain: 'admin' },
  'api/settings/senders': { domain: 'admin' },
  'api/settings/senders/[id]': { domain: 'admin' },
  // The control panel for who can see what: reading it maps the fund's data.
  'api/settings/access': { domain: 'admin' },
  // Outside firms and who works for them; their activity log reads every member's actions.
  'api/settings/engagements': { domain: 'admin' },
  'api/settings/engagements/[id]/activity': { domain: 'admin' },
  'api/settings/whitelist': { domain: 'admin' },
  'api/settings/whitelist/[id]': { domain: 'admin' },
  'api/onboarding/inbound-email': { domain: 'admin' },
  'api/onboarding/postmark': { domain: 'admin' },
  'api/onboarding/senders': { domain: 'admin' },
  // The setup-progress count for the getting-started banner and sidebar (GET) and fund-wide step
  // skips (PATCH); admin-only, re-checked in-handler.
  'api/onboarding/progress': { domain: 'admin' },
  'api/usage': { domain: 'admin' },
  'api/test-claude-key': { domain: 'admin' },
  'api/test-openai-key': { domain: 'admin' },
  'api/transcription/test': { domain: 'admin' },
  // Reading fund settings feeds the app shell for every member. Writing is *mostly* administration
  // — but `displayName` is deliberately member-writable ("any user can do this"), and the route
  // already refuses every admin-only field to a non-admin via its `hasAdminFields` check. Gating
  // the whole PATCH as admin took away a member's own name.
  'api/settings': { domain: 'admin', level: { GET: 'any', PATCH: 'any' } },
  // Any member sees the team roster; changing it is administration.
  'api/settings/members': { domain: 'admin', level: { GET: 'any' } },
  'api/settings/members/[id]': { domain: 'admin' },

  // ── A member's own data — membership is the whole test ─────────────────────
  // The Analyst gates each domain block internally against this same resolver, so gating the route
  // on any one domain would wrongly deny a member who holds a different one.
  'api/analyst': { domain: 'portfolio', level: 'any' },
  // A user's own conversations, scoped by user_id in the route.
  'api/analyst/conversations': { domain: 'portfolio', level: 'any' },
  'api/analyst/conversations/[id]': { domain: 'portfolio', level: 'any' },
  // Personal preferences, not fund data.
  'api/settings/theme': { domain: 'portfolio', level: 'any' },
  'api/settings/notifications': { domain: 'portfolio', level: 'any' },
  // The caller's own daily and weekly digests (lib/digest): each event is cut to their access inside.
  'api/settings/digests': { domain: 'portfolio', level: 'any' },
  'api/settings/digests/slack': { domain: 'portfolio', level: 'any' },
  'api/settings/digests/test': { domain: 'portfolio', level: 'any' },
  'api/settings/nav-layout': { domain: 'portfolio', level: 'any' },
  // The member's own OAuth connections (MCP connector, v1 API): listing and revoking their own
  // tokens, scoped to their user and fund in the handler.
  'api/settings/connected-apps': { domain: 'portfolio', level: 'any' },
  // The caller's own linked sign-ins (lib/account-links.ts): a user's own data, like connected apps.
  'api/account/links': { domain: 'portfolio', level: 'any' },
  'api/settings/linked-sign-ins': { domain: 'admin' },
  // Mailbox reading (lib/mailbox): each member's OWN mailbox, feeding Inbound. Disconnecting is
  // always allowed, even with Inbound hidden. The fund switch is an admin setting.
  'api/mailbox': { domain: 'portfolio', feature: 'inbound', level: { GET: 'read', DELETE: 'any' } },
  'api/mailbox/settings': { domain: 'admin' },
  'api/mailbox/backfill': { domain: 'portfolio', feature: 'inbound' },
  'api/mailbox/sync': { domain: 'portfolio', feature: 'inbound' },
  'api/mailbox/connect/google': { domain: 'portfolio', feature: 'inbound', level: 'write' },
  'api/mailbox/connect/google/callback': { domain: 'portfolio', feature: 'inbound', level: 'write' },
  'api/mailbox/connect/microsoft': { domain: 'portfolio', feature: 'inbound', level: 'write' },
  'api/mailbox/connect/microsoft/callback': { domain: 'portfolio', feature: 'inbound', level: 'write' },
  'api/settings/reminders': { domain: 'admin' },
  'api/settings/dashboard-entities': { domain: 'admin' },
  // Entity groups: managing them is administration (and admins only in the handler).
  'api/settings/vehicle-groups': { domain: 'admin' },
  // Connected funds: asking another fund to connect, answering, and pairing LPs across them. Admin
  // on both sides, by design (lib/fund-connections) — and admins only in the handler.
  'api/settings/fund-connections': { domain: 'admin' },
  'api/settings/fund-connections/[id]': { domain: 'admin' },
  'api/settings/fund-connections/[id]/pairs': { domain: 'admin' },
  'api/settings/reminders/test': { domain: 'admin' },
  'api/auth/activity': { domain: 'portfolio', level: 'any' },
  // Affinity issues ONE KEY PER USER, scoped to that user's own permissions, so each member
  // connects their own. It lives under /settings but it is not administration.
  'api/settings/affinity': { domain: 'portfolio', level: 'any' },
  // A member's own sign-ins to outside MCP servers (lib/mcp-client/servers.ts): their own
  // credential, like the Affinity key. Features that use a connection gate themselves.
  'api/settings/connectors': { domain: 'portfolio', level: 'any' },
  'api/settings/connectors/[server]': { domain: 'portfolio', level: 'any' },
  'api/settings/connectors/[server]/connect': { domain: 'portfolio', level: 'any' },
  'api/settings/connectors/[server]/callback': { domain: 'portfolio', level: 'any' },
  // Turning a connector on or off for the whole fund.
  'api/settings/connectors/[server]/fund': { domain: 'admin' },
  // A member's OWN agent credentials: GET lists only their keys, POST mints one for them. The
  // route refuses the read-only demo itself, and every call the key later makes is re-checked
  // against its owner's live grants — so the key can never exceed them. Gating this as admin
  // contradicted the whole point: a member granted write in a domain must be able to drive it
  // from an agent, which means being able to create the credential.
  'api/accounting/keys': { domain: 'portfolio', level: 'any' },
  // Same reasoning: this is the member authorizing an MCP client to act AS THEM. `grantableScope`
  // already caps what the token may carry, and the demo is refused in the handler.
  'api/oauth/consent': { domain: 'portfolio', level: 'any' },
  // The plugin a member installs in Claude or ChatGPT to reach this deployment: static skills and
  // this deployment's own connector address, no credential and no fund data. Membership is the
  // test because any member may connect an assistant (see api/accounting/keys above); what the
  // assistant can then read is decided per tool, per call, by that member's grants.
  'api/plugin': { domain: 'portfolio', level: 'any' },
}

/**
 * Entries whose route file may legitimately be ABSENT from a clone — local-only surfaces kept out
 * of git (see .gitignore). Mapped as normal on a machine that has them; missing everywhere else,
 * and the coverage test must not report that as a stale entry.
 *
 * Keep this tiny. A route that is merely unused should be deleted, not listed here.
 */
export const OPTIONAL_ROUTES = new Set<string>([
  // The demo fixtures are this install's marketing content, not product — they live outside git.
  'api/demo/seed',
])

/**
 * Routes with no domain gate, each with the reason it needs none. A route belongs here only if it
 * authenticates by some other means or serves no fund data — "it seemed fine" is not a reason.
 */
export const UNGATED_ROUTES: Record<string, string> = {
  // Stable native/external boundary. Each authenticated route accepts OAuth only and resolves
  // the token owner's live fund membership and grants in-handler; metadata is public discovery.
  'api/v1/meta': 'Public instance discovery; contains no fund-specific data.',
  'api/v1/me': 'OAuth-only v1 endpoint with live principal access checks in-handler.',
  'api/v1/chat': 'OAuth-only; shared Analyst orchestration enforces the token owner\'s live access.',
  'api/v1/chat/stream': 'OAuth-only; same preparation and orchestration as /api/v1/chat, streamed.',
  'api/v1/conversations': 'OAuth-only; queries are scoped to the token user and fund in-handler.',
  'api/v1/conversations/[id]': 'OAuth-only; reads and deletes are scoped to token user and fund.',
  'api/v1/pending-actions': 'OAuth-only; rows are fund-scoped and filtered by live domain access.',
  'api/v1/pending-actions/[id]/approve': 'OAuth-only; requires token write scope and live domain write access.',
  'api/v1/pending-actions/[id]/reject': 'OAuth-only; requires token write scope and live domain write access.',

  // Pre-authentication, or the act of authenticating.
  'api/auth/branding': 'Pre-auth: login page branding.',
  'api/auth/logout': 'Ends a session.',
  'api/auth/signup': 'Pre-auth by definition.',
  'api/setup': 'First-run bootstrap, before any fund exists.',
  'api/onboarding/check-domain': 'Pre-fund: is this email domain claimed.',
  'api/onboarding/fund': 'Creates the fund and its first admin; PATCH (later wizard steps) checks the admin role in the handler.',
  'api/onboarding/join': 'Requests membership; the caller has none yet.',

  // Their own credential, not a session. These resolve an API key or OAuth token and enforce
  // access per tool — see lib/accounting/api-keys.ts.
  // Per-row domain gating in the handler: a fund's queue spans domains, so the route can't name
  // one. The list filters each row by hasAccess(read); approve/reject resolve the row's domain and
  // require write. See lib/pending-actions and the plan-analyst-live-tools design.
  'api/pending-actions': 'Queue spans domains; each row filtered by hasAccess(read) in-handler.',
  'api/pending-actions/[id]/approve': 'Domain resolved from the row; write enforced in-handler.',
  'api/pending-actions/[id]/reject': 'Domain resolved from the row; write enforced in-handler.',
  'api/pending-actions/[id]/undo': "A run's domains resolved from the row; write in each enforced in-handler, as approve.",

  // A checklist's area is its record's (accounting for a close, LP capital for calls,
  // distributions and statements, LP relations for a letter), so the route can't name one.
  'api/checklists': 'Checklists span record types; each row filtered by its record type\'s read access in lib/checklists, start needs write on the template\'s.',
  'api/checklists/[id]': 'Area resolved from the checklist\'s record type; read to open, write to work or review, enforced in lib/checklists.',
  'api/checklists/templates': 'Templates span record types; read on each record type to list, write on its own to save, enforced in lib/checklists/templates.ts.',

  'api/mcp': 'MCP: authenticates by API key/OAuth token; gated per tool by domain.',
  'api/agent/reports/[token]': 'Signed, one-hour link an agent tool issued (lib/agent/report-links.ts); re-checks the member\'s live membership, lp_capital grant and entities in-handler; an investor connector link (portal_statement) re-checks the LP account and the fund\'s portal and connector switches instead.',
  'api/agent/call-notices/publish': 'Called by this deployment\'s own agent functions, not a browser: authenticated by a signed five-minute token naming the fund, the member and the exact publish (lib/agent/notice-publish-link.ts); re-checks in-handler that the member is still a member with agent access on, an admin for everything but call receipts (as the app\'s own doors), with lp_relations/lp_portal write (a staged publish_call_notices, publish_distribution_notices, send_call_receipts or publish_lp_statements) or lp_capital write (a proposed call\'s notices), and the vehicle within their entities.',
  'api/accounting/mcp': 'MCP (legacy path): as api/mcp.',
  'api/agent': 'Agent REST: as api/mcp.',

  // OAuth protocol surface for the MCP server.
  'api/oauth/metadata/authorization-server': 'RFC 8414 metadata; public by spec.',
  'api/oauth/metadata/protected-resource': 'RFC 9728 metadata; public by spec.',
  'api/oauth/register': 'RFC 7591 dynamic client registration.',
  'api/oauth/revoke': 'Bearer-token revocation.',
  'api/oauth/token': 'Token exchange; the credential is the auth.',

  // Service-triggered: shared CRON_SECRET, fail-closed if unset.
  'api/cron/affinity-sync': 'Cron: CRON_SECRET.',
  'api/cron/crypto-wallet-sync': 'Cron: CRON_SECRET.',
  'api/cron/mailbox-sync': 'Cron: CRON_SECRET.',
  'api/mailbox/push/gmail': 'Gmail push via Pub/Sub: GMAIL_PUBSUB_TOKEN in the URL; it only prompts a read.',
  'api/mailbox/push/outlook': 'Microsoft Graph change notifications: per-subscription clientState; it only prompts a read.',
  'api/cron/fee-periods': 'Cron: CRON_SECRET.',
  'api/cron/recurring-entries': 'Cron: CRON_SECRET.',
  'api/cron/deal-research': 'Cron: CRON_SECRET.',
  'api/cron/deal-screen': 'Cron: CRON_SECRET.',
  'api/cron/deals-digest': 'Cron: CRON_SECRET.',
  'api/cron/memo-agent-worker': 'Cron: CRON_SECRET.',
  'api/cron/company-updates-ocr': 'Cron: CRON_SECRET.',
  'api/cron/entity-documents-ocr': 'Cron: CRON_SECRET.',
  'api/cron/company-updates-backfill': 'Cron: CRON_SECRET.',
  'api/cron/document-hashes': 'Cron: CRON_SECRET.',
  'api/cron/ops-reminders': 'Cron: CRON_SECRET.',
  'api/cron/company-followups': 'Cron: CRON_SECRET.',
  'api/cron/company-news': 'Cron: CRON_SECRET.',
  'api/cron/digests': 'Cron: CRON_SECRET.',
  'api/cron/access-expiry': 'Cron: CRON_SECRET.',
  'api/cron/tick': 'Cron: CRON_SECRET.',

  // Inbound from third parties, authenticated by a token in the path or a provider signature.
  'api/webhooks/transcription/[token]': 'Inbound webhook: per-job single-use callback token in the path (SEC-010).',
  'api/csp-report': 'Browser-sent CSP violation reports; no credential exists to require. Rate-limited per platform IP, body capped, fields allowlisted before logging.',
  'api/inbound-email': 'Inbound email webhook.',
  'api/inbound-email/resend': 'Inbound email webhook (Resend).',
  'api/slack/interactions': 'Slack button presses: verified with the fund\'s Slack signing secret, then decided as the linked member through the pending-action service (lib/slack/interactions.ts).',
  'api/public/submit/[token]': 'Public deal-submission form; path token.',
  'api/public/intake/[token]': 'Intake webhook for deals; path token (stored hashed), per-source rate limit.',

  // A separate identity model: LP portal accounts, scoped per investor entity by resolveLpAccess.
  // Deliberately NOT merged into fund-member domains — see plans/plan-access-control.md.
  'api/portal/access-history': 'LP portal: resolveLpAccess.',
  'api/portal/activate': 'LP portal: invite activation.',
  'api/portal/activity': 'LP portal: resolveLpAccess.',
  'api/portal/analyst': 'LP portal: resolveLpAccess.',
  'api/portal/authorized-users': 'LP portal: resolveLpAccess.',
  'api/portal/connections': 'LP portal: resolveLpAccess; only the signed-in person\'s own investor-connector tokens.',
  'api/portal/contact': 'LP portal: resolveLpAccess.',
  'api/portal/change-requests': 'LP portal: resolveLpAccess; only the investor\'s primary account may ask, and only for its own investors.',
  'api/portal/documents': 'LP portal: resolveLpAccess.',
  'api/portal/documents/[id]': 'LP portal: resolveLpAccess.',
  'api/portal/letters': 'LP portal: resolveLpAccess.',
  'api/portal/letters/[id]': 'LP portal: resolveLpAccess.',
  'api/portal/letters/[id]/pdf': 'LP portal: resolveLpAccess.',
  'api/portal/me': 'LP portal: resolveLpAccess.',
  'api/portal/mcp': 'Investor connector: authenticates by an OAuth token bound to the portal audience and one fund; re-checks the LP account and the fund\'s portal and connector switches on every call (lib/portal/principal.ts).',
  'api/portal/messages': 'LP portal: resolveLpAccess.',
  'api/portal/notices': 'LP portal: resolveLpAccess.',
  'api/portal/notices/ack': 'LP portal: resolveLpAccess.',
  'api/portal/onboarding': 'LP portal: resolveLpAccess.',
  'api/portal/onboarding/upload-url': 'LP portal: resolveLpAccess.',
  'api/portal/onboarding/consent': 'LP portal: resolveLpAccess.',
  'api/portal/overview': 'LP portal: resolveLpAccess.',
  'api/portal/snapshots': 'LP portal: resolveLpAccess.',
  'api/portal/snapshots/[id]': 'LP portal: resolveLpAccess.',
  'api/portal/snapshots/[id]/pdf': 'LP portal: resolveLpAccess.',
  'api/portal/statement/pdf': 'LP portal: resolveLpAccess.',

  // No fund data: these list what models a configured provider offers, for the model picker.
  'api/claude-models': 'Model list; no fund data.',
  'api/openai-models': 'Model list; no fund data.',
  'api/og': 'Renders an OG card from its own query params; reads nothing.',
  'api/pwa-icon':
    "Home-screen icon PNG. Must answer a browser that has no session — a manifest's icons are " +
    'fetched without credentials. Reads only the fund name and accent, which the sign-in page shows.',

  // The demo fund's own bootstrap; it provisions the read-only demo, which holds no real data.
  // Sign-in itself is no longer a route: it moved to the `startDemo` server action, which mints
  // the session server-side instead of handing credentials to the browser.
  'api/demo/seed': 'Demo fund provisioning.',
}
