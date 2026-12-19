// Which domain owns each table — the database half of the access model.
//
// `route-domains.ts` answers "may this caller CALL this route?" and `page-domains.ts` answers the
// same for a server page. Both are application gates, and both are bypassed entirely by a browser
// that skips Next.js and talks to PostgREST with the public anon key and its own JWT. That is
// SEC-002: the app's per-domain grants existed only in TypeScript, while RLS said "any member of
// the fund may read this, and any non-viewer may write it".
//
// So this registry is the third: every table in `public` gets a rule, and the RLS migration
// (20260902174637_enforce_domain_access_rls.sql) is written against it. `table-domains.test.ts`
// fails when a table exists in a migration but not here, so a new table cannot ship without
// someone answering the question — the same shape as the route and page registries.
//
// The database-side resolver is `public.domain_access(fund_id, domain, feature)`, which mirrors
// `effectiveAccess` in lib/access/effective.ts check for check. `rls-domain-parity.test.ts` pins
// the two together: the feature defaults and primary-feature map are duplicated into SQL, and a
// silent drift there is a silent grant.

import type { Domain } from './domains'
import type { FeatureKey } from '@/lib/types/features'

export type TableRule =
  /**
   * Fund-scoped, gated by a domain. The common case.
   *
   * SELECT needs `read` in `domain`, INSERT/UPDATE/DELETE need `write`. `feature` names the
   * fund-level switch when the domain spans several (`relationships` covers `interactions` and
   * `notes`; a fund switches those independently), exactly as the route gates do.
   */
  | { scope: 'fund'; domain: Domain; feature?: FeatureKey; note?: string }
  /**
   * Fund-scoped and PRIVATE TO ITS OWNER: `user_id = auth.uid()` on top of fund membership, with
   * no domain gate because the row belongs to the user rather than to a content area.
   *
   * This is the conversation fix. Analyst conversation summaries are replayed into the system
   * prompt, so "every member may read and write every member's conversations" was not only a
   * disclosure but a persistent prompt-injection channel between colleagues.
   */
  | { scope: 'owner'; column: string; note: string }
  /** Owner-private with no fund column at all — keyed on the user directly. */
  | { scope: 'user'; column: string; note: string }
  /**
   * Fund-scoped, readable by whoever holds ANY of several domains, written by one.
   *
   * RLS policies are permissive and OR together, so "readable by accounting OR lp_capital OR
   * gp_economics OR portfolio" is expressible directly rather than by widening to every member.
   */
  | { scope: 'multi'; read: Domain[]; write: Domain; note: string }
  /**
   * Fund-scoped, readable by ANY member, writable by admins only. For the small set of tables the
   * app itself reads with the user-context client before it knows anything about grants — the
   * feature map that decides the nav, the vehicle registry every domain names.
   */
  | { scope: 'member'; note: string }
  /** Fund-scoped, and the ROW names its own domain in a `domain` column. Only `pending_actions`. */
  | { scope: 'row_domain'; column: string; note: string }
  /** No fund column; reached through a parent row that has one. */
  | { scope: 'parent'; domain: Domain; parent: string; column: string; parentKey?: string }
  /**
   * Not reachable through the Data API at all: `anon` and `authenticated` lose every privilege and
   * the service role keeps them. Credentials, tokens, and infrastructure counters — nothing a
   * browser should be able to name, let alone select.
   */
  | { scope: 'service'; note: string; appendOnly?: true }
  /** Global reference data with no tenant: readable by any signed-in user, written by the service role. */
  | { scope: 'reference'; note: string }
  /** Deliberately world-readable. */
  | { scope: 'public'; note: string }
  /**
   * Left exactly as it is. Its existing policies already express something this registry's shapes
   * do not — LP-portal identity, self-service membership — and rewriting them generically would
   * lose it. Every entry says why.
   */
  | { scope: 'keep'; note: string }

export const TABLE_RULES: Record<string, TableRule> = {
  // ---- Portfolio ---------------------------------------------------------------------------
  companies: { scope: 'fund', domain: 'portfolio' },
  company_documents: { scope: 'fund', domain: 'portfolio' },
  company_summaries: { scope: 'fund', domain: 'portfolio' },
  company_updates: { scope: 'fund', domain: 'portfolio' },
  company_update_artifacts: { scope: 'fund', domain: 'portfolio' },
  company_update_chunks: { scope: 'fund', domain: 'portfolio' },
  letter_check_settings: { scope: 'service', note: "A vehicle's letter-check setting (advisory or required, tolerance); read and written only by the letter-reconciliation routes and tools (service role, lib/letter-reconciliation/settings.ts)." },
  letter_figure_sets: { scope: 'service', note: 'The frozen, hashed figures a quarterly LP letter is written from; read and written only by the letter-reconciliation code and the letter brief (service role, lib/letter-reconciliation/figure-set.ts).' },
  letter_reconciliation_explanations: { scope: 'service', note: "A person's reason for one reconciliation break, kept with the difference it explains; service role only (lib/letter-reconciliation/run.ts)." },
  letter_verifications: { scope: 'service', note: "The verification log of LP letters (each run's findings and the hash of the text it checked); read and written only by the letter routes and tools (service role, lib/letter-verification/store.ts)." },
  letter_reconciliations: { scope: 'service', note: 'Letter reconciliation runs (the eight checks for a vehicle and quarter end); read and written only by the letter-reconciliation routes and tools (service role, lib/letter-reconciliation/run.ts).' },
  lp_change_requests: { scope: 'service', note: 'LPs\' requests to change their record or add an authorized user; read and written only by the portal and LP-capital routes and tools (lib/lps/change-requests.ts).' },
  account_links: { scope: 'service', note: 'Linked sign-ins (user → group); read and written only by /api/account/links and the connector pool lookup (lib/account-links.ts, lib/agent/master-admin.ts).' },
  account_link_codes: { scope: 'service', note: 'Hashed one-time codes that prove one person holds both sign-ins being linked (lib/account-links.ts).' },
  fund_records: { scope: 'service', appendOnly: true, note: 'What people and their assistants filed from a session; read and written only by /api/records and the record tools (lib/records), which check the area and entity.' },
  engagements: { scope: 'service', note: 'Outside firms (fund admin, tax, audit, compliance) and their dates; read and written only by the admin settings API (lib/access/engagements.ts).' },
  company_contacts: { scope: 'service', note: 'People at a portfolio company and which of them get metric requests; read and written only by /api/companies/[id]/contacts and the contact tools (lib/companies/contacts.ts).' },
  email_request_messages: { scope: 'service', note: 'Provider message and thread ids of sent metric requests, so follow-ups can reply in the same thread; written and read only by lib/requests.' },
  company_news_items: { scope: 'service', note: 'Dated news about portfolio companies with its source; written by the company-news worker, read and dismissed through /api/companies/[id]/news, /api/portfolio/news and the company_news tool, which check the company is visible (lib/companies/news.ts).' },
  company_update_backfill_jobs: { scope: 'service', note: 'Operator backfill jobs; status is served by fund-scoped API routes.' },
  company_update_backfill_items: { scope: 'service', note: 'Per-email backfill progress; worker-only.' },
  credit_facilities: { scope: 'service', note: 'A vehicle\'s subscription line or other borrowing; read and written through the LP-capital routes and agent tools (lib/accounting/credit-facility.ts).' },
  credit_facility_events: { scope: 'service', note: 'Draws, repayments, interest and fees on a credit facility; same write path as credit_facilities.' },
  carry_escrow_events: { scope: 'service', note: 'Carried interest paid into or released from a third-party escrow; read and written through the gp_economics carry-escrow route and read by the ILPA Reporting Template (lib/accounting/carry-escrow.ts).' },
  recycled_proceeds: { scope: 'service', note: 'Recycled exit proceeds, per vehicle; read and written through the LP-capital agent tools and their staged actions (lib/accounting/recycling.ts).' },
  entity_documents: { scope: 'service', note: 'An entity\'s governing documents; served by routes that check the caller can see the entity (lib/entity-documents).' },
  entity_document_chunks: { scope: 'service', note: 'Searchable text of entity_documents; read through the same entity-checked routes and the Analyst tool.' },
  metrics: { scope: 'fund', domain: 'portfolio' },
  metric_values: { scope: 'fund', domain: 'portfolio' },
  default_metrics: { scope: 'fund', domain: 'portfolio' },
  default_metric_exclusions: { scope: 'fund', domain: 'portfolio' },
  // NOT feature 'imports': that key gates the import ROUTES (api/import*), not the review
  // queue. Gating the queue on it made /review return nothing for a member of a fund whose
  // imports switch is admin-only — a blank page, proven against the live database.
  // Its FUND proposals (issue_type fund_*) are narrower, by restrictive policy: readable only with the
  // investments feature, and written only by the service role
  // (20261009200000_parsing_reviews_fund_rows_service_only.sql).
  parsing_reviews: { scope: 'fund', domain: 'portfolio' },
  ask_response_overrides: { scope: 'fund', domain: 'portfolio', feature: 'asks' },
  investment_transactions: { scope: 'fund', domain: 'portfolio', feature: 'investments' },
  holding_valuations: { scope: 'service', note: "Each holding's quarterly choice (held at the last round or valued) and a valued holding's memo, workbook and proposed mark; read and written only by the valuation routes and tools (service role, lib/portfolio/valuations.ts), which check portfolio / investments." },
  // The mailbox is portfolio INTAKE, not deal flow — ROUTE_DOMAINS says so for every api/emails*
  // route, with a comment about the 403 that taught them. Filing it under dealflow here meant a
  // fund with `deals: off` served /emails/[id] and then showed nothing in it.
  inbound_emails: { scope: 'fund', domain: 'portfolio', feature: 'inbound', note: 'The mailbox, matching api/emails*: portfolio plus the `inbound` switch, so "Admins only" holds against the Data API too (20261121120000).' },
  // The "asks" table — api/requests* is portfolio + asks.
  email_requests: { scope: 'fund', domain: 'portfolio', feature: 'asks' },
  fund_group_config: { scope: 'fund', domain: 'portfolio' },
  fund_cash_flows: { scope: 'fund', domain: 'portfolio' },
  // The fund-of-funds register: our holdings IN other funds, which is a position like any other.
  fund_capital_events: { scope: 'fund', domain: 'portfolio', feature: 'investments' },
  fund_holding_terms: { scope: 'fund', domain: 'portfolio', feature: 'investments' },
  fund_nav_statements: { scope: 'fund', domain: 'portfolio', feature: 'investments' },

  // ---- Relationships (candid internal commentary — the reason this domain is separable) -----
  interactions: { scope: 'fund', domain: 'relationships', feature: 'interactions' },
  company_notes: { scope: 'fund', domain: 'relationships', feature: 'notes' },
  note_company_subscriptions: { scope: 'owner', column: 'user_id', note: 'One user’s subscriptions.' },
  note_notification_preferences: { scope: 'owner', column: 'user_id', note: 'One user’s preferences.' },
  note_reads: { scope: 'user', column: 'user_id', note: 'Read receipts, keyed on the user; no fund column.' },

  // ---- Deal flow ---------------------------------------------------------------------------
  inbound_deals: { scope: 'fund', domain: 'dealflow' },
  known_referrers: { scope: 'fund', domain: 'dealflow' },
  routing_corrections: { scope: 'fund', domain: 'dealflow' },

  // (The heartbeat_* tables were dropped by 20260723000001; `fund_notes` by 20260301000002, which
  //  folded it into company_notes with a null company_id; `lp_associates_overrides` by
  //  20260722000000. A dropped table gets no rule — see the note on DROPPED_TABLES in the test.)

  // ---- Diligence ---------------------------------------------------------------------------
  diligence_deals: { scope: 'fund', domain: 'diligence' },
  diligence_documents: { scope: 'fund', domain: 'diligence' },
  diligence_notes: { scope: 'fund', domain: 'diligence' },
  diligence_memo_drafts: { scope: 'fund', domain: 'diligence' },
  diligence_agent_sessions: { scope: 'fund', domain: 'diligence' },
  diligence_attention_items: { scope: 'fund', domain: 'diligence' },
  diligence_call_transcripts: { scope: 'fund', domain: 'diligence' },
  diligence_checklist_items: { scope: 'fund', domain: 'diligence' },
  diligence_qa_chats: { scope: 'fund', domain: 'diligence' },
  diligence_rounds: { scope: 'fund', domain: 'diligence' },
  firm_schemas: { scope: 'fund', domain: 'diligence' },
  style_anchor_memos: { scope: 'fund', domain: 'diligence' },
  diligence_memo_voice: { scope: 'service', note: "A fund's memo voice, house rules and examples; read and written only by gated routes and agent tools." },
  deal_screening_skills: { scope: 'service', note: "A fund's deal screening skill; read and written only by gated routes and agent tools." },
  deal_intake_sources: { scope: 'service', note: 'Intake webhook sources (hashed URL token, field map); read and written only by gated routes, the public intake route and agent tools.' },
  deal_intake_events: { scope: 'service', note: 'Posts an intake webhook received; read and written only by gated routes, the public intake route and agent tools.' },
  affinity_write_settings: { scope: 'service', note: 'Per-fund Affinity write-back settings (list, field map, switches); read and written only by an admin-gated route and agent tools.' },
  affinity_writes: { scope: 'service', note: 'What screened deals write to Affinity, proposed then posted; read and written only by gated routes, the deal-screen worker and agent tools.' },
  deal_screens: { scope: 'service', note: 'Screens of inbound deals with the fund\'s skill; read and written only by gated routes, the deal-screen worker and agent tools.' },
  memo_agent_prompts: { scope: 'fund', domain: 'diligence' },
  fund_memo_presets: { scope: 'fund', domain: 'diligence' },

  // ---- Accounting --------------------------------------------------------------------------
  chart_of_accounts: { scope: 'fund', domain: 'accounting' },
  journal_entries: { scope: 'fund', domain: 'accounting' },
  journal_postings: { scope: 'fund', domain: 'accounting' },
  fiscal_periods: { scope: 'fund', domain: 'accounting' },
  bank_transactions: { scope: 'fund', domain: 'accounting' },
  vendors: { scope: 'fund', domain: 'accounting' },
  allocation_runs: { scope: 'fund', domain: 'accounting' },
  allocation_results: { scope: 'fund', domain: 'accounting' },
  vehicle_accounting_settings: { scope: 'fund', domain: 'accounting' },
  portfolio_company_fees: { scope: 'fund', domain: 'accounting' },
  qb_account_mappings: { scope: 'fund', domain: 'accounting' },
  qb_import_runs: { scope: 'fund', domain: 'accounting' },
  fund_construction_models: { scope: 'fund', domain: 'accounting' },
  // Marks and wallet balances are ledger inputs. They are read and written only through the
  // service role, by api/companies/[id]/{price-feed,wallets} (portfolio domain, scoped per entity in
  // the handler) and the close; no browser path reads them, so RLS keeps them under accounting.
  crypto_wallets: { scope: 'fund', domain: 'accounting' },
  crypto_wallet_balances: { scope: 'fund', domain: 'accounting' },
  crypto_asset_groups: { scope: 'service', note: "A fund's asset groups for tokens; read and written only by the wallet routes and tools (service role, lib/crypto-wallets)." },
  crypto_stablecoin_allocations: { scope: 'service', note: 'Stablecoins an entity holds for something other than its own use; read and written only by the wallet tools and the statements (service role, lib/crypto-wallets/allocations.ts).' },
  crypto_tokens: { scope: 'service', note: 'Tokens and their holding and group mapping; read and written only by the wallet routes, tools and sync worker (service role, lib/crypto-wallets).' },
  crypto_wallet_transactions: { scope: 'service', note: "The wallet ledger; read and written only by the wallet routes, tools and sync worker, which scope each row to the caller's entities (service role, lib/crypto-wallets)." },
  crypto_cutovers: { scope: 'service', note: 'When an entity moved from a lump token holding to per-token holdings, and what that wrote; read and written only by the wallet routes and tools (service role, lib/crypto-wallets).' },
  crypto_wallet_credentials: { scope: 'service', note: 'Encrypted read-only exchange API keys for a wallet; read only by the sync (service role, lib/crypto-wallets).' },
  crypto_wallet_positions: { scope: 'service', note: "What the chain reported a wallet holding; written by the sync worker and read through the wallet routes and tools, scoped to the caller's entities (service role, lib/crypto-wallets)." },
  price_feeds: { scope: 'fund', domain: 'accounting' },
  price_observations: { scope: 'fund', domain: 'accounting' },
  // The quarterly close (20260920*). Rounding carry-forward is read under the same accounting
  // gate as the ledger; the rest are written by the close and read through its routes only.
  close_allocation_rounding: { scope: 'fund', domain: 'accounting' },
  journal_entry_allocations: { scope: 'service', note: 'Links a source entry to the allocation entries the close posted for it; written by the close, read through accounting routes.' },
  journal_entry_allocation_skips: { scope: 'service', note: 'Posted entries whose P&L was deliberately not allocated on posting (allocation off, or self-allocated); written by posting, read by the close.' },
  // Cross-fund by design (lib/fund-connections): served only by admin-only settings routes and the
  // report-card generators, with the service role. Never on the Data API.
  fund_connections: { scope: 'service', note: 'A connection between two funds, asked by one fund\'s admin and accepted by the other\'s; admin-only settings routes.' },
  lp_investor_links: { scope: 'service', note: 'An LP paired across two connected funds, approved by both funds\' admins; read by the report cards, managed by admin-only settings routes.' },
  fund_connection_events: { scope: 'service', note: 'Audit trail of fund connections and LP pairs; written by lib/fund-connections.', appendOnly: true },
  close_reviews: { scope: 'service', note: 'Close review runs; written by the close and served by the accounting close routes.' },
  close_review_checks: { scope: 'service', note: 'Per-check results of a close review; worker-written, served with their review.' },
  close_bundles: { scope: 'service', appendOnly: true, note: 'A close\'s reproducibility bundle (ledger snapshot, terms, engine statements, manifest); written by the close, served by the gated close-bundle route; append-only, enforced by trigger.' },
  accounting_schedules: { scope: 'service', note: 'Recurring journal entries (fixed lines or a management fee spread) and their cadence and mode; served by the recurring-entries route, MCP tools and daily run (accounting).' },
  accounting_schedule_lines: { scope: 'service', note: 'Posting lines of a recurring journal entry; managed with their entry.' },
  forecast_plans: { scope: 'service', note: 'Budgets and rolling forecasts; served only by the budgeting routes/tools, which gate accounting (no separate budgeting switch since 20261010400000) and management_company for a manco.' },
  forecast_rules: { scope: 'service', note: 'Account rules of a forecast plan; managed through the budgeting service with their plan.' },
  forecast_overrides: { scope: 'service', note: 'Month overrides of a forecast plan; managed through the budgeting service with their plan.' },
  forecast_versions: { scope: 'service', note: 'Immutable published/approved snapshots of a forecast plan; served by the budgeting routes.' },
  forecast_entries: { scope: 'service', note: 'Compiled forecast entries (draft and per version) — never journal entries; served by the budgeting routes.' },
  manco_fee_links: { scope: 'service', note: 'Which funds pay which management company and on what billing cycle; managed through the budgeting service, which needs both vehicles\' grants to write one.' },
  forecast_postings: { scope: 'service', note: 'Balanced postings of forecast entries; read with their entries.' },

  // ---- Management company --------------------------------------------------------------------
  // NOTE the tables that are NOT here. A management company's ledger lives in the same
  // `journal_entries` / `journal_postings` / `chart_of_accounts` rows as every fund's, filed under
  // its own `vehicle_id`, so RLS on those tables cannot separate the two: a per-row rule would have
  // to join fund_vehicles on every posting, on the hot path, to answer a question the application
  // already answers per request. The boundary is drawn at the request instead — `assertVehicleDomain`
  // (lib/accounting/vehicle-domain.ts) resolves the vehicle's kind before any accounting route runs
  // and requires `management_company` for a manco.
  //
  // That is a real limitation and worth stating plainly: a member holding `accounting` who skips
  // Next.js and queries PostgREST directly can still read the manco's postings, exactly as SEC-002
  // describes for any table gated at the wrong grain. Closing it means moving the manco's ledger to
  // its own tables or teaching the RLS predicate about vehicle kind; until then this table — the one
  // thing that is manco-only by construction — is gated where it can be.
  intercompany_transactions: { scope: 'fund', domain: 'management_company' },
  receipts: { scope: 'service', note: 'Receipts behind journal entries; served by the receipts routes, which resolve the receipt\'s entity (management-company grant for a manco\'s) or require every-entity visibility for an unassigned one.' },
  management_fee_periods: { scope: 'service', note: 'Each vehicle\'s management fee schedule written out by period, with its bookings and invoice; served by the fee-periods route and MCP tools (accounting).' },
  management_fee_period_lines: { scope: 'service', note: 'The per-partner lines of a management fee period; read and written only with its period.' },
  partnership_invoices: { scope: 'service', note: 'Quarterly partnership-expense invoices between two entities; served by the invoices route, which checks the caller may see both.' },
  partnership_invoice_lines: { scope: 'service', note: 'Which Due-from postings each partnership invoice bills; read and written only with its invoice.' },
  partnership_invoice_adjustments: { scope: 'service', note: 'Credits and charges typed onto a partnership invoice that change its amount due; read and written only with its invoice.' },
  partnership_allocation_rules: { scope: 'service', note: 'The saved allocation basis for a vendor\'s expenses billed by one entity to one fund; read and written only by the invoices and receipts routes.' },

  // ---- LP capital --------------------------------------------------------------------------
  lp_entities: { scope: 'fund', domain: 'lp_capital' },
  lp_investors: { scope: 'fund', domain: 'lp_capital' },
  lp_investments: { scope: 'fund', domain: 'lp_capital' },
  lp_snapshots: { scope: 'fund', domain: 'lp_capital' },
  lp_positions: { scope: 'fund', domain: 'lp_capital', feature: 'lp_tracking' },
  lp_capital_events: { scope: 'fund', domain: 'lp_capital' },
  capital_calls: { scope: 'fund', domain: 'lp_capital' },
  capital_call_lines: { scope: 'fund', domain: 'lp_capital' },
  proposed_capital_calls: { scope: 'service', note: 'Proposed capital calls awaiting an admin\'s approval; served only by the lp_capital proposed-calls route, never to an LP.' },
  distributions: { scope: 'fund', domain: 'lp_capital' },
  distribution_lines: { scope: 'fund', domain: 'lp_capital' },
  commitment_events: { scope: 'fund', domain: 'lp_capital' },
  vehicle_closings: { scope: 'fund', domain: 'lp_capital' },
  vehicle_closing_members: { scope: 'fund', domain: 'lp_capital' },
  partner_allocation_terms: { scope: 'fund', domain: 'lp_capital' },

  // ---- GP economics (carry is NOT structurally part of the ledger — see DOMAIN_META) --------
  capital_settlement_review_history: { scope: 'service', appendOnly: true, note: 'Immutable history of scoped payment reconciliation decisions.' },
  capital_opening_links: { scope: 'service', note: 'Which statement observation each opening entry represents; read only by the server-side evidence resolver.' },
  capital_settlement_reviews: { scope: 'service', note: 'Explicit payment links; validated atomically and accessed through tenant-scoped lp_capital routes.' },
  carry_payments: { scope: 'fund', domain: 'gp_economics' },
  vehicle_partner_ownership: { scope: 'fund', domain: 'gp_economics' },
  vehicle_gp_links: { scope: 'fund', domain: 'gp_economics' },
  vehicle_waterfall_terms: { scope: 'fund', domain: 'gp_economics' },

  // ---- LP relations ------------------------------------------------------------------------
  lp_letters: { scope: 'fund', domain: 'lp_relations', feature: 'lp_letters' },
  lp_letter_templates: { scope: 'fund', domain: 'lp_relations', feature: 'lp_letters' },
  lp_letter_shares: { scope: 'fund', domain: 'lp_relations', feature: 'lp_letters' },
  fund_data_versions: { scope: 'service', note: 'One counter per fund, bumped by triggers whenever a table the live LP report reads changes; read only by the stored-report loader (service role, lib/accounting/live-report-cache.ts).' },
  lp_report_cache: { scope: 'service', note: "The last whole-fund LP report and the data version it was built at, so the report cards and PDFs need not rebuild it; read and written only by lib/accounting/live-report-cache.ts (service role), behind the LP-capital gates of its routes." },
  admin_pulls: { scope: 'service', note: "An administrator's figures saved for an admin-reported vehicle, as they arrived; read and written only by the LP-capital admin-figures route and tools (service role, lib/admin-reporting/store.ts)." },
  checklist_items: { scope: 'service', note: "Checklist items (status, note, evidence, automatic check result, who did it); read and written only by the checklist routes and tools, which check the record's area (service role, lib/checklists)." },
  checklist_templates: { scope: 'service', note: "A fund's checklist templates; read and written only by the checklist routes and tools, which check the record type's area (service role, lib/checklists/templates.ts)." },
  checklists: { scope: 'service', note: "Checklists on records (a close, a call, a distribution, a quarter's statements, a letter) and their review; read and written only by the checklist routes and tools, which check the record's area (service role, lib/checklists)." },
  statement_review_settings: { scope: 'service', note: "A vehicle's statement review settings (materiality, the reviewer's instructions, watched accounts, known adjustments); read and written only by the LP-capital statement-review routes and tools (service role, lib/statement-review/settings.ts)." },
  statement_reviews: { scope: 'service', note: "Statement review runs (a vehicle's package for a period, the checks and their findings); read and written only by the LP-capital statement-review route and tools (service role, lib/statement-review/store.ts)." },
  admin_lp_links: { scope: 'service', note: "Which app partner each administrator partner is, per vehicle; read and written only by lib/admin-reporting/store.ts behind the LP-capital gate." },
  vehicle_reported_figures: { scope: 'service', note: "Fund figures another system reports (the administrator's net TVPI, DPI, IRR); read and written only by the fund economics loader, the letter brief and record_fund_figures (service role), behind the accounting gate (lib/accounting/reported-figures.ts)." },
  lp_letter_profiles: { scope: 'service', note: "An entity's letter profile; read and written only by the LP letter routes and tools (service role), which check lp_relations / lp_letters." },
  document_templates: { scope: 'service', note: "A fund's own document templates (LP letters); read and written only by the agent tools, which check lp_relations / lp_letters." },
  document_renders: { scope: 'service', note: 'Documents generated from document_templates; printed by the report-link route after the same check.' },
  lp_documents: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_document_shares: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_onboarding_items: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_onboarding_item_documents: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_onboarding_events: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_snapshot_shares: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_live_report_shares: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_messages: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  // Who was emailed what: a notice, a statement, a letter, a document, a reply. One row per send.
  lp_deliveries: { scope: 'fund', domain: 'lp_relations', feature: 'lp_portal' },
  lp_access_events: { scope: 'fund', domain: 'lp_relations', feature: 'lp_activity' },

  // ---- Compliance --------------------------------------------------------------------------
  compliance_filings: { scope: 'fund', domain: 'compliance' },
  compliance_deadlines: { scope: 'fund', domain: 'compliance' },
  compliance_links: { scope: 'fund', domain: 'compliance' },
  compliance_fund_settings: { scope: 'fund', domain: 'compliance' },
  fund_compliance_profile: { scope: 'fund', domain: 'compliance' },
  compliance_workflows: { scope: 'parent', domain: 'compliance', parent: 'compliance_deadlines', column: 'deadline_id' },
  compliance_entry_data: { scope: 'parent', domain: 'compliance', parent: 'compliance_deadlines', column: 'deadline_id' },
  compliance_items: { scope: 'reference', note: 'The regulatory catalogue itself — the same rows for every fund.' },

  // ---- Administration ----------------------------------------------------------------------
  authorized_senders: { scope: 'fund', domain: 'admin', note: 'Who may mail data INTO the fund. SEC-001 made this admin-only in the app.' },
  ai_usage_logs: { scope: 'fund', domain: 'admin', note: 'Spend and prompt metadata across every domain.' },
  user_activity_logs: { scope: 'owner', column: 'user_id', note: 'One user\u2019s own trail. api/auth/activity returns the caller\u2019s; the admin audit view reads it with the service role.' },

  // ---- Read-by-any-member, written by admins -------------------------------------------------
  fund_settings: {
    scope: 'member',
    note: 'The feature map decides the nav, so every member reads it before any grant is resolved — and two server pages read it with the USER client (app/(app)/companies/[id], /emails/[id]). Gating it to admins would blank those pages.',
  },
  fund_vehicles: {
    scope: 'multi',
    read: ['accounting', 'lp_capital', 'gp_economics', 'portfolio'],
    write: 'accounting',
    note: 'Four domains name a vehicle; none of them owns it. Permissive policies OR together, so this says exactly that rather than widening to every member. The names are not the sensitive part — the balances hanging off them are, and those are gated on their own tables.',
  },

  // ---- Row carries its own domain ------------------------------------------------------------
  pending_actions: {
    scope: 'row_domain',
    column: 'domain',
    note: 'A staged write names the domain it would write to, so the row gates itself: drafting needs read, approving needs write, and neither leaks an accounting action to someone holding only portfolio.',
  },

  // ---- Owner-private -------------------------------------------------------------------------
  analyst_conversations: {
    scope: 'owner',
    column: 'user_id',
    note: 'Summaries are replayed into the Analyst system prompt, so a colleague who could write your conversation could write your prompt. Owner-only is the containment.',
  },

  dashboard_preferences: {
    scope: 'owner',
    column: 'user_id',
    note: 'One user’s dashboard entity selection (excluded entity ids). Written by api/dashboard/entities with the service role; the fund-wide default lives on fund_settings.',
  },

  // ---- Never through the Data API ------------------------------------------------------------
  fund_api_keys: { scope: 'service', note: 'API key material.' },
  affinity_credentials: { scope: 'service', note: 'Per-user Affinity API key.' },
  mcp_connections: { scope: 'service', note: 'Per-user OAuth tokens for outside MCP servers.' },
  oauth_clients: { scope: 'service', note: 'Client secrets and the redirect-URI allowlist.' },
  oauth_tokens: { scope: 'service', note: 'Access/refresh token hashes.' },
  oauth_authorization_codes: { scope: 'service', note: 'Single-use authorization codes and PKCE challenges.' },
  agent_active_funds: { scope: 'service', note: 'Which master admin pool fund a connector is working in (lib/agent/master-admin.ts).' },
  app_settings: { scope: 'service', note: 'Global inbound address and its webhook token.' },
  allowed_signups: { scope: 'service', note: 'The signup allowlist decides who may exist at all.' },
  rate_limit_entries: { scope: 'service', note: 'Counters; readable rows would make the limiter forgeable.' },
  demo_sessions: { scope: 'service', note: 'Anonymous demo telemetry, written server-side.' },
  vehicle_groups: { scope: 'service', note: 'Admin-defined sections for the entity lists. Read by api/vehicle-groups and api/settings/vehicle-groups with the service role, which filter the entity assignments by canSeeVehicle.' },
  saved_dashboards: { scope: 'service', note: 'A member\'s saved dashboard recipes (name, view, arguments; no figures). Read and written only by the MCP dashboard tools, which scope to the credential\'s fund and member and re-check the view\'s domain on open (lib/agent/dashboard-tools.ts).' },
  custom_views: { scope: 'service', note: 'A member\'s custom view specs (blocks over the query datasets; no figures). Read and written only by /api/views and the MCP custom-view tools, which scope to the member\'s fund and member and check every block against the viewer\'s access when it loads (lib/custom-views).' },
  custom_view_versions: { scope: 'service', note: 'Every saved spec of a custom view, written by lib/custom-views/store.ts with the service role.' },
  memo_agent_jobs: { scope: 'service', note: 'Already locked down by 20260509000002_memo_agent_jobs_lockdown.sql.' },
  api_idempotency_keys: { scope: 'service', note: 'Stored response bodies for /api/v1 financial approvals, replayed on retry.' },
  // ---- Tax reporting (merged from the SPV branch, 2026-09-03) ----------------------------------
  // Every one of these is service-role only by the branch's own security pass, and for a reason
  // worth keeping: a K-1 line is a partner's allocated income, a tax form carries legal name and
  // TIN last-four, and a delivery consent is a legal fact about electronic delivery. A "fund
  // members read their fund's rows" policy is the wrong shape for all of them — the routes that
  // serve them gate on the `tax` domain + the `tax_reporting` feature, and a browser-side
  // grant would hand every figure to a member the middleware would have refused.
  lp_tax_forms: { scope: 'service', note: 'W-9/W-8 facts per partner: legal name, TIN last-four, country, state.' },
  k1_packages: { scope: 'service', note: 'A tax year’s K-1 package; frozen once issued.' },
  k1_partners: { scope: 'service', note: 'Per-partner K-1 header within a package.' },
  k1_lines: { scope: 'service', note: 'Per-partner allocated income by K-1 box.' },
  lp_wire_instructions: { scope: 'service', note: 'Partners\' bank details, numbers encrypted by the app; admin-only routes.' },
  tax_year_closes: { scope: 'service', note: 'Closed tax years; reopening must go through the route, never a console.' },
  accounting_audit_events: { scope: 'service', appendOnly: true, note: 'The books\' audit trail — voids, reopens, approvals, commitment edits; append-only, enforced by trigger.' },
  tax_year_close_events: { scope: 'service', appendOnly: true, note: 'Append-only history of tax-year closes and reopens; written by the route, never edited.' },
  received_k1s: { scope: 'service', note: 'K-1s received from underlying funds, gating the close.' },
  k1_deliveries: { scope: 'service', note: 'Electronic K-1 delivery records.' },
  k1_delivery_consents: { scope: 'service', note: 'A partner’s consent to electronic delivery — a legal fact, never manufacturable from a browser.' },
  mailbox_connections: { scope: 'service', note: "Members' own connected mailboxes (encrypted refresh tokens); read and written only by the mailbox routes, sync worker and MCP tools with the service-role key." },
  mailbox_messages: { scope: 'service', note: 'Which mailbox messages were taken, by Message-ID, so one is never taken twice; service-role only.' },
  company_followup_sends: { scope: 'service', note: 'Which follow-up emails went to which portfolio company; read and written only by the Asks routes, MCP tools and cron with the service-role key.' },
  member_digests: { scope: 'service', note: "Members' own daily and weekly digest settings; read and written only by the digest Settings routes, MCP tools and the digests worker with the service-role key." },
  member_slack_links: { scope: 'service', note: 'Which Slack user each member is (Slack buttons act as that member); read and written only by the digest and Slack routes, MCP tools and the digests worker with the service-role key.' },
  reminder_deliveries: { scope: 'service', note: 'Which reminder thresholds were emailed; the ops-reminders cron is the only reader and writer.' },
  // ---- Deliberately public -------------------------------------------------------------------
  site_content: { scope: 'public', note: 'Legacy: the in-app marketing page that read it moved to hemrock.com (tdavidson/content). Table kept; nothing reads or writes it.' },

  // ---- Left alone, with reasons ---------------------------------------------------------------
  funds: { scope: 'keep', note: 'Membership defines the tenant; its policy is the root of get_my_fund_ids and predates domains.' },
  fund_members: { scope: 'keep', note: 'You must be able to read your own membership before any domain can be resolved.' },
  fund_member_access: { scope: 'keep', note: 'Already own-grants-or-admin (20260716000008); a domain gate here would be circular.' },
  company_vehicles: { scope: 'keep', note: 'Derived company ↔ entity links, written only by security-definer triggers; read scoped to the caller\'s entities (20261007100100).' },
  fund_member_vehicles: { scope: 'keep', note: 'Entity grants: a member reads their own rows only; written by the settings API with the service role (20261007100000).' },
  fund_domain_defaults: { scope: 'keep', note: 'Same — the inputs to the resolver cannot be gated by the resolver.' },
  fund_join_requests: { scope: 'keep', note: 'A request is made by someone who is not yet a member, so membership cannot gate it.' },
  lp_accounts: { scope: 'keep', note: 'LP-portal identity: rows belong to LP users who are not fund members at all.' },
  lp_account_links: { scope: 'keep', note: 'Binds an LP portal account to an investor; read by the portal as that LP.' },
  lp_authorized_users: { scope: 'keep', note: 'An LP’s delegates — governed by the LP’s own account, not by fund domains.' },
}

/** Tables whose rows are private to one user, whatever their fund role. */
export function isOwnerScoped(table: string): boolean {
  const rule = TABLE_RULES[table]
  return rule?.scope === 'owner' || rule?.scope === 'user'
}

/** The domain gating a table, or null when its rule is not domain-shaped. */
export function domainForTable(table: string): Domain | null {
  const rule = TABLE_RULES[table]
  if (!rule) return null
  return rule.scope === 'fund' || rule.scope === 'parent' ? rule.domain : null
}
