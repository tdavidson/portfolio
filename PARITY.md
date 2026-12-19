# Headless parity: the app vs MCP and the API

Re-audited 2026-11-30 against `main` at aa70377, then updated as the tools in the "Closed on" sections landed. The rule this file checks: anything a member can do in the web app, they can do over MCP and the REST agent API, with the same access rules.

The headless surface is one tool registry, served at `/api/mcp` and `/api/agent` (`lib/accounting/agent-tools.ts` and `lib/agent/*-tools.ts`). MCP and REST expose the same tools, so the comparison is app vs registry. The LP portal has its own MCP (`lib/portal/mcp-tools.ts`), and its rows are judged against that.

**Method.** All 457 `route.ts` files under `app/api` were listed, including the 73 added since the 2026-10-14 audit. Each mutating handler, and each GET that feeds a distinct view, report or export, was matched to the tool whose handler calls the same `lib` function, using the registry's own descriptions and input schemas (352 tools). Every gap and partial from the earlier audit was checked again against the current tools.

- *Gap* means no tool does it.
- *Partial* means a tool exists but lacks something the app has; the last column says what.
- Sign-in, OAuth plumbing, cron, webhooks and the inbound-mail receiver are not member actions and are left out.

This file lists only what is still missing. What was closed since the last audit is summarised at the end, newest first.

## Access rules

The same answer from all three doors (web route, MCP, REST) is pinned by `tests/three-door-parity.test.ts`, which runs every access preset, an admin, the demo viewer and a member with nothing through 92 route/tool pairs. Each tool also carries its route's domain in its manifest (`domain`, `accessDomain`). This audit is about missing capability: it did not re-derive every tool's access by hand beyond what that test pins. A tool that mirrors a route should add its pair there.

## Summary

| Area | Gap | Partial | Rows |
|---|---:|---:|---:|
| Accounting: ledger, bank, close, statements | 10 | 6 | 16 |
| LP capital, carry, tax, LP relations, management company | 7 | 9 | 16 |
| Portfolio: companies, updates, metrics, emails, compliance | 21 | 15 | 36 |
| Deal flow and diligence | 22 | 10 | 32 |
| Settings, team, approvals, AI usage | 21 | 10 | 31 |
| Investor portal (portal MCP) | 1 | 1 | 2 |
| **Total** | **82** | **51** | **133** |

A row can group related actions on one screen (view, add, edit and delete a metric definition, say), so these counts are not directly comparable with the earlier audit's 297 gaps and partials. Most of the drop comes from tools added since; a dozen rows are features added after that audit (carry escrow, portfolio-company fee offsets, engagements, fund connections, letter sync from Word or Google Docs, and others).

## What would most help running the fund headless

Ranked by how often each blocks a chat- or script-driven workflow, not by count.

1. **Tax season.** The tax-year lock, K-1 packages and their delivery (e-K-1 consent included), tax forms, realized gains and the state worklist now have tools. Still app-only: a draft K-1 workbook, and recording a tax form outside onboarding.
2. **LP relations and notices.** The inbox, onboarding, live report sharing, LP documents, emailed call notices, call receipts and publishing capital account statements now have tools. Still app-only: onboarding facts and history, previewing the portal as an investor, and the portal activity log.
3. **The management company.** GP economics, carry escrow, portfolio-company fees, intercompany charges, the management company overview, deal-by-deal carry and an entity family's intercompany balances now have tools.
4. **Books upkeep.** Vendors, the 1099 worksheet, journal filters, account edits, LP closings, an entity's wire instructions and notice period, the statement workpaper, and unposting or ignoring posted bank rows now have tools.
5. **Company upkeep.** Fund default metrics, general team notes, price feeds, crypto wallets attached to a holding (wallet accounts and their ledgers have tools), deleting documents and data points, and the compliance profile and filing status are app-only.
6. **Inbound email.** There is no general inbox: an email that was not waiting for a keyless fund cannot be opened, assigned, rerouted or reprocessed. An email's reviews can now be listed and approved or dismissed together.
7. **Team and access.** Per-member grants, fund default access, join requests, revoking an entity grant, removing a sender, the signup allow-list, engagements and turning a product off are app-only.
8. **Diligence finishing.** The partner Q&A interview, deleting or reclassifying data-room documents, deleting notes and checklist items, replacing or reordering the checklist, overriding scores, memo paragraph order, draft history, and the Affinity and Drive imports have no tools.

## Remaining gaps by area

### Accounting: ledger, bank, close, statements

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| Backfill investment entries into the ledger | `accounting/investments (POST backfill)` | gap | - | Wrap `backfillDerivedEntries` / `backfillAllVehicles` with dry run |
| Tracked positions vs what the ledger carries | `accounting/investments (GET)` | partial | `portfolio_summary` | The ledger-vs-tracker gap to book |
| Link an investment entry to a bank row; list unbanked investments | `accounting/investment-bank-match (GET/POST)` | gap | - | Wrap `unbankedInvestments`, `matchInvestmentToBank` |
| Bank feed with review kinds and duplicate candidates | `accounting/bank (GET)` | partial | `list_bank_transactions` | Review kind, QuickBooks and investment duplicate candidates |
| Resolve a suspected duplicate bank row | `accounting/bank/duplicates (POST)` | gap | `ignore_bank_transaction` (drafted rows) | Link to the QuickBooks or investment entry, or keep separate |
| Fund growth time series (quarterly, NAV composition) | `accounting/fund-timeseries (GET)` | gap | `query_funds` (monthly P&L and cash) | Wrap `fundTimeseries` |
| Dated LP positions grid (tracking vehicles): view, edit one, import | `accounting/positions (GET/PUT)`, `positions/import (POST)` | gap | `lp_capital_summary`, `delete_lp_positions` | View, edit and import the grid |
| Account register with balance carried in and running balance | `accounting/ledger (GET)` | partial | `query_ledger` | Carried-in and running balance |
| Seed the default chart onto an existing entity | `accounting/chart (POST)` | partial | `setup_fund` (new entities only) | `ensureVehicleAccounts` for an existing entity |
| Book per-LP opening capital balances | `accounting/opening-balances (POST)` | partial | `post_entry` by hand | A tool that ensures capital accounts and books the cutover |
| Audit trail of accounting changes (CSV) | `accounting/audit-log (GET)` | partial | `audit_log` (outside firms), `verify_audit_trail` | The full trail of who changed what (`loadAuditTrail`) |
| QuickBooks: create cost accounts for discovered companies | `accounting/quickbooks/mapping/discover (POST)` | gap | `journal_import_accounts` | Discover and create |
| QuickBooks: import history | `accounting/quickbooks/import (GET)` | gap | - | List past imports |
| QuickBooks: tie out the trial balance | `accounting/quickbooks/tie-out (POST)` | gap | - | TB vs QuickBooks TB |
| Attribute pooled LP capital to per-LP accounts | `accounting/attribute-lp-capital (POST)` | gap | - | Preview and apply |
| LP-snapshot cutover to capital events: preview, apply, revert | `accounting/cutover (GET/POST/DELETE)` | gap | - | One-off fund-wide migration, admin-only |

### LP capital, carry, tax, LP relations, management company

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| Preview a pro-rata call split | `accounting/capital-calls (POST preview)` | partial | `issue_capital_call` shows it once staged | A preview that stages nothing |
| Preview a proposed call's notice PDF for one partner | `accounting/proposed-calls/pdf (GET)` | gap | `lp_proposed_calls` | The notice PDF |
| Capital-account roll-forward with period column, IRR, advances, stranded capital | `accounting/capital-accounts (GET)` | partial | `capital_accounts` (inception to date), `lp_statement` (one LP) | All partners for a period |
| Switch a partner between GP and LP class | `accounting/lps (PATCH)` | gap | `add_partner` sets class on add only | Change class |
| K-1 workbook for the preparer | `accounting/k1-packages/export (GET)` | partial | `tax_package_zip` (final packages only) | Standalone or draft workbook |
| Record a partner's tax form (W-9/W-8) | `accounting/tax-forms (POST)` | partial | `tax_forms` (standing), `lp_onboarding_review` (records one when verifying a tax_form item) | Record or replace one outside onboarding |
| LP onboarding facts and history | `lps/onboarding/facts`, `lps/onboarding/history (GET)` | gap | `lp_onboarding` (the checklist) | Extracted facts and the item history |
| Preview the portal as an investor | `lps/preview (GET)` | partial | `lp_report_card_pdf`, `lp_snapshot_pdf` | What this LP sees, uploaded-document download |
| Portal activity log (logins, views, downloads) | `lp-activity (GET)` | gap | `lp_delivery_log` (emails only) | |
| Export all LP investors and positions to Excel | `lps/export/excel (POST)` | partial | `lp_live_report`, `query_lps` | The .xlsx |
| Legacy LP snapshots: create, edit, delete | `lps/snapshots (POST/PUT/DELETE)` | partial | `lp_list_snapshots`, `lp_snapshot` | Writes (legacy) |
| Letter style-guide templates: view, create, edit, delete | `lp-letters/templates` | gap | `lp_letter_profile_save` (`template` field) | |
| Edit a letter: back to draft, generation and company prompts | `lp-letters/[id] (PATCH)` | partial | `lp_write_letter` | Revert to draft; prompts |
| Delete a letter | `lp-letters/[id] (DELETE)` | gap | - | |
| Pull edits back from the letter's Word file or Google Doc | `lp-letters/[id]/pull-word`, `pull-google-doc (POST)` | partial | `lp_write_letter` (the assistant pastes the text) | The diff against the file |
| Attach or remove a letter's source files | `lp-letters/[id]/sources (POST/DELETE)` | gap | `lp_letter_brief` (`sources` per call) | Stored sources |

### Portfolio: companies, updates, metrics, emails, compliance

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| Add a company with chosen default metrics, custom metrics or holding type | `companies (POST)` | partial | `create_company`, `set_holding_type` | Default-metric subset, custom metrics |
| Set a company's Google Drive folder | `companies/[id] (PATCH)` | partial | `update_company` (everything else) | Drive folder |
| Record or edit a split or income transaction, post-money or ownership | `companies/[id]/investments (POST)`, `[txnId] (PATCH)` | partial | `record_investment`, `update_investment` | `split` and `income` types; post-money, ownership fields |
| Bulk import investment transactions | `import/investments (POST)` | partial | `record_investment`, `stage_run` | One call per row |
| AI import of the portfolio from a spreadsheet | `import (POST)` | partial | `portfolio_import_preview`, then per-row tools | Applying the proposal in one step |
| Bulk import documents and match them to companies | `import/documents (POST)` | partial | `submit_company_update`, `add_company_document` | Many files matched across companies |
| Edit one data point by id, move it to another period, delete it | `metric-values/[id] (PATCH/DELETE)` | partial | `record_metric_value` (overwrites a period) | Edit by id, delete |
| Fund default metrics: view, add, edit, delete, apply to all | `default-metrics`, `default-metrics/apply` | gap | `create_company` (seeds on create) | |
| A company's default metrics: see, opt out, seed missing ones | `companies/[id]/default-metrics` | gap | - | |
| General team notes: read, post, edit, pin, move, delete | `dashboard/notes` | gap | `add_company_note` (needs a company) | |
| Notes feed across companies | `notes (GET)` | gap | - | |
| Delete a company document | `companies/[id]/documents/[docId] (DELETE)` | gap | `read_company_document` | |
| Original file of an update attachment or email attachment | `company-updates/[id]/artifacts`, `emails/[id]/attachment (GET)` | partial | `get_updates`, `inbox_read` (text only) | A download link |
| Delete an email attachment | `emails/[id]/attachment/[index] (DELETE)` | gap | - | |
| Edit or delete a governing document | `entities/[id]/documents/[docId] (PATCH/DELETE)` | gap | `list_entity_documents`, `add_entity_document` | Edit kind, title, date; delete; download |
| Fund holding: edit terms (commitment, fees) | `portfolio/fund-holdings/[id] (PATCH)` | gap | `fund_register` (read) | |
| Fund holding: edit or delete a NAV statement | `portfolio/fund-holdings/[id]/nav (PATCH/DELETE)` | partial | `record_nav_statement` (same date replaces) | Delete; rebook later NAVs |
| Fund holding: pending manager-email reviews | `portfolio/fund-holdings/[id] (GET)` | partial | `fund_register`, `review_queue` | Reviews on the holding |
| Price feed: view, set, record a quote, book the mark, stop | `companies/[id]/price-feed` | gap | `update_company` (`price_feed_enabled` only) | |
| Crypto wallets attached to a holding: view balance variance, add, verify, remove | `companies/[id]/wallets` | gap | - | |
| Wallet accounts: list, add, change, sync, import a CSV | `crypto/wallets`, `crypto/wallets/[id]/sync`, `crypto/wallets/[id]/import` | match | `crypto_wallets`, `crypto_wallet_save`, `crypto_wallet_sync`, `crypto_wallet_import_csv` | |
| Wallet ledger: read, classify, ignore, restore | `crypto/ledger` | match | `crypto_wallet_ledger`, `crypto_wallet_classify` | |
| Tokens and asset groups: map to a holding and group, carry value-only, mark a group cash equivalent | `crypto/tokens`, `crypto/groups` | match | `crypto_tokens`, `crypto_token_update`, `crypto_asset_groups`, `crypto_asset_group_save` | |
| Token composition (by custodian, compared with an earlier date; token_positions dataset for views) | `crypto/composition` | match | `crypto_composition`, `query_portfolio` (`token_positions`) | |
| Wallet statement for a period | `crypto/wallets/[id]/statement` | match | `crypto_wallet_statement` | |
| Wallet account proof of control | `crypto/wallets/[id]/verify` | match | `crypto_wallet_verify` | |
| History provider key, digital assets balance sheet line, token price schedule | `crypto/settings` | match | `crypto_wallet_settings` | |
| Post wallet rows to the books: preview, post, unpost | `crypto/posting` | match | `crypto_wallet_post_preview`, `crypto_wallet_post`, `crypto_wallet_unpost` | |
| Token price feeds and prices for a date | `crypto/prices` | match | `crypto_token_prices` | |
| Book token marks for a date (review, pick, book) | `crypto/marks` | match | `crypto_token_marks_preview`, `crypto_token_marks_book` | |
| Book a date's wallet movements and token marks (staged or posted) | `crypto/stage` | match | `crypto_stage_entries` | |
| Cutover from a lump holding: preview, apply, undo | `crypto/cutover` | match | `crypto_cutover_preview`, `crypto_cutover`, `crypto_cutover_undo` | |
| Exchange API key (Gemini) | `crypto/wallets/[id]/credentials` | match | `crypto_wallet_credentials` | |
| A company's recent interactions; the interactions log | `companies/[id]/interactions`, `interactions (GET)` | gap | - | |
| Browse all inbound emails | `emails (GET)` | partial | `inbox_waiting` (keyless only), `get_updates` | A general inbox |
| Open any inbound email with metrics and reviews | `emails/[id] (GET)` | partial | `inbox_read` (waiting only) | |
| Assign an email to a company; set its status | `emails/[id] (PATCH)` | partial | `inbox_done` (waiting only) | |
| Reroute an email (reporting, interactions, deals, audit) | `emails/[id]/reroute (POST)` | gap | - | |
| Reprocess an email | `emails/[id]/reprocess (POST)` | partial | `reprocess_company_update` (saved updates) | Other routes |
| Accept an inbound email into a data room; dismiss the proposal | `emails/[id]/accept-to-diligence (POST/DELETE)` | partial | `diligence_add_documents` | From the email by index; dismiss |
| Data request: draft, recipients, send | `requests (GET/POST)`, `requests/send (POST)` | partial | `data_request_send` (preview, test, send), `data_request_status` | Saved drafts (`requests POST`) |
| Company follow-up emails: settings, schedule, due date, send now | `requests/followups (GET/PATCH)`, `requests/followups/send (POST)` | full | `company_followups`, `set_company_followups`, `send_company_followups` | |
| Connect Outlook for sending | `auth/microsoft`, `settings/outlook (DELETE)` | known difference | `environment_status` (mailboxes), `update_fund_connections` (provider, client id, tenant, send-as) | Connecting is a Microsoft sign-in in the browser |
| Save the fund's Slack bot token and signing secret | `settings/slack (PATCH botToken, signingSecret)` | known difference | `slack_settings`, `set_slack_settings` (approvals, refresh), `environment_status` (`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`) | Secrets go in Settings or the environment, never through a chat |
| Mark a company's data-request response | `requests/responses (PATCH)` | gap | - | |
| Compliance profile questionnaire | `compliance/profile (POST)` | gap | `compliance_calendar` | |
| Set which filings apply; mark one filed, not applicable or dismissed | `compliance/settings (POST/PATCH)` | gap | `compliance_calendar` (read) | |
| Compliance resource links | `compliance/links` | gap | - | |
| Known referrers: list, add, remove | `known-referrers` | gap | `query_deals` | |
| Rename a vehicle, change its kind, deactivate, set aliases | `vehicles (PATCH)` | gap | `merge_vehicles`, `set_entity_profile` | |
| Vehicle letterhead (logo, name, address, email): view, set | `vehicles (GET/PATCH)` | partial | `entity_profile`, `set_entity_profile` (mailing address, which is the letterhead address) | Logo, name, email |
| Vehicle groups | `vehicle-groups (GET)`, `settings/vehicle-groups` | gap | - | View; create, rename, reorder, delete, assign |

### Deal flow and diligence

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| Re-run AI screening on an inbound deal | `deals/[id]/regenerate (POST)` | partial | `deals_update_inbound` (write the analysis yourself) | The server re-run |
| Preview the screening prompt on a sample pitch | `deals/preview (POST)` | gap | - | Admin |
| Set a deal's memo stage | `diligence/[id] (PATCH)` | partial | `diligence_update_deal` | `current_memo_stage` |
| Analyze only some documents | `diligence/[id]/agent/ingest (POST)` | partial | `diligence_run_agent` | `document_ids` |
| Re-run the checklist assessment only | `diligence/[id]/agent/checklist-assessment (POST)` | partial | `diligence_run_agent` (analyze) | Checklist-only stage |
| Delete a data-room document; reclassify it | `diligence/[id]/documents/[docId] (DELETE/PATCH)` | gap | `diligence_list_documents` | |
| Emails waiting to join a data room | `diligence/[id]/email-intake (GET)` | gap | - | |
| Import from Google Drive; browse the linked folder | `documents/from-drive`, `documents/drive-files` | gap | `diligence_document_upload_url` | |
| Import from Affinity; link, search, unlink | `documents/from-affinity`, `diligence/[id]/affinity` | gap | The assistant's own Affinity connector + `diligence_add_research` | |
| Import a Specter profile into the data room | `documents/from-specter` | partial | The assistant's own Specter connector + `diligence_add_research` | The stored profile document |
| Transcribe a call recording | `diligence/[id]/agent/transcribe (POST)` | gap | - | |
| List deal notes; delete one | `diligence/[id]/notes (GET/DELETE)` | partial | `diligence_add_note`, `diligence_deal_detail` (summary) | Each note; delete |
| Edit a checklist item's agent notes or partner facts | `diligence/[id]/checklist (PATCH)` | partial | `diligence_update_checklist_item` (adds facts) | Edit or remove facts, agent notes |
| Delete a checklist item | `diligence/[id]/checklist (DELETE)` | gap | - | |
| Add an empty checklist section | `diligence/[id]/checklist (POST add_section)` | partial | `diligence_add_checklist_item` | Section without an item |
| Reorder the checklist | `diligence/[id]/checklist (POST reorder)` | gap | - | |
| Replace the checklist from text or the fund template | `diligence/[id]/checklist (POST replace)` | gap | - | |
| Fund-wide default checklist template | `diligence/checklist-template (GET/PATCH)` | gap | - | |
| Partner Q&A interview: start, answer, add, exclude, delete, finish | `diligence/[id]/agent/qa/*` | gap | - | |
| Q&A chat history: view, clear | `diligence/[id]/qa-chat (GET/DELETE)` | gap | `diligence_ask` (not saved) | |
| Memo draft history; one past draft | `diligence/[id]/drafts (GET)` | partial | `diligence_memo` (current, or a closed round) | Every draft |
| Override rubric scores | `drafts/[draftId] (PATCH score_edits)` | gap | - | |
| Reorder or hide memo paragraphs | `drafts/[draftId] (PATCH paragraph_order)` | gap | - | |
| Edit research findings, gap analysis, cross-document flags | `drafts/[draftId] (PATCH research_output …)` | gap | `diligence_add_research` (add only) | |
| Memo presets: create, edit, delete | `diligence/memo-presets` | gap | `diligence_memo_settings` (read) | |
| Per-stage memo-agent prompt guidance | `diligence/prompts (GET/PATCH)` | gap | - | |
| Memo agent model defaults and cost caps | `firm/memo-agent-defaults (GET/PATCH)` | gap | - | |
| Schema history; roll back a schema | `firm/schemas/[name]/history`, `rollback` | gap | `diligence_memo_settings_save` (new version) | |
| Style anchors: list, view, edit, delete | `firm/style-anchors` | gap | `diligence_add_sample_memo` | |
| Fund-wide diligence inbox (attention items across deals) | `diligence/inbox (GET)` | partial | `diligence_memo` per deal | Cross-deal list |
| Diligence analytics (pipeline by partner, cycle times) | `diligence/analytics (GET)` | gap | `query_diligence` (raw rows) | |
| Per-deal AI usage and cost | `diligence/[id]/usage (GET)` | gap | - | |

### Settings, team, approvals, AI usage

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| View all fund settings | `settings (GET)` | partial | `setup_status`, `environment_status` | Deal, currency, lot method, review retention, feature levels in one read |
| Set fund currency and lot method | `settings (PATCH currency, lotMethod)` | gap | - | |
| Deal intake: thesis, screening prompt, intake on, default vehicle | `settings (PATCH deal*)` | gap | - | |
| AI summary prompt for company updates | `settings (PATCH aiSummaryPrompt)` | gap | - | |
| Approval email subject and body | `settings (PATCH approvalEmail*)` | partial | `update_fund_connections` (sender name and address) | Subject and body |
| Set AI mode back to the server key | `settings (PATCH aiMode)` | partial | `setup_fund` (`assistant` only) | `server` |
| Fund address and letterhead contact email | `settings (PATCH fundAddress, fundContactEmail)` | gap | `set_entity_profile` (per vehicle, no address) | |
| Retain resolved reviews and their TTL | `settings (PATCH retainResolvedReviews)` | gap | - | |
| Disable user activity tracking | `settings (PATCH disableUserTracking)` | gap | - | |
| Turn a product off; set a feature's level beyond members or admins | `settings (PATCH featureVisibility)` | partial | `setup_fund` (`products` adds, `featureAccess`) | Off; hidden |
| Deal web research settings | `settings/deal-research (GET/PUT)` | gap | `deals_research_inbound` (one deal) | |
| Ops reminder digest: settings, send a test | `settings/reminders`, `reminders/test` | gap | `whats_due` | |
| My email notification preferences | `settings/notifications (GET/PATCH)` | gap | - | |
| Change my display name | `settings (PATCH displayName)` | gap | - | |
| Fund default dashboard entities | `settings/dashboard-entities (GET/PUT)` | gap | - | |
| View team members and join requests | `settings/members (GET)` | partial | `setup_status` (counts) | Names, emails, requests |
| Approve or reject a join request | `settings/members/[id] (PATCH)` | gap | - | |
| Access grid: view grants and fund defaults | `settings/access (GET)` | partial | `setup_status` (presets) | Per-member grants |
| Set one member's grant for one area | `settings/access (PATCH userId, domain)` | gap | `setup_fund` (whole preset) | |
| Set fund default access for new members | `settings/access (PATCH domain)` | gap | - | |
| Revoke a member's entity grant | `settings/access (PATCH entity grants)` | partial | `setup_fund` (adds only) | Remove |
| Clear a member's access end date | `settings/access (PATCH accessExpiresAt)` | partial | `setup_fund` (sets only) | Clear |
| Engagements (outside firms): list, create, edit, assign, end; activity | `settings/engagements` | gap | `audit_log` (what they did) | |
| Signup allow-list: list, add a pattern, remove | `settings/whitelist` | partial | `setup_fund` (exact emails) | Patterns, list, remove |
| Remove an authorized sender | `settings/senders/[id] (DELETE)` | gap | `setup_fund` (adds) | |
| Fund connections (another fund's data): request, list, approve pairs, remove | `settings/fund-connections` | partial | `fund_connection_pairs`, `pair_connected_investors`, `unpair_connected_investors` | Admin. Requesting, accepting and ending a connection stay in Settings: they name another fund's admin by email |
| Turn a deal connector (Specter, Affinity) on or off for the fund | `settings/connectors/[server]/fund (PATCH)` | gap | - | The OAuth sign-in itself stays in the browser |
| AI usage and cost | `usage (GET)` | gap | - | |
| Setup health (env vars, DB tables, auth) | `setup (GET)` | partial | `setup_status`, `environment_status` | DB and auth checks |
| Test transcription (Deepgram) | `transcription/test (GET)` | gap | - | |
| Upload a style-anchor memo | `firm/style-anchors/upload-url`, `style-anchors (POST)` | gap | `diligence_add_sample_memo` | Could follow the signed-upload pattern |

### Investor portal (portal MCP)

| Action | App route | Status | Nearest tool today | What is missing |
|---|---|---|---|---|
| Access history of a shared item | `portal/access-history (GET)` | gap | - | |
| Legacy snapshot by id and its PDF | `portal/snapshots/[id] (GET)`, `[id]/pdf` | partial | `show_my_position`, `statement_pdf` | Retired snapshots |

## Deliberately not on the headless surface

Each of these is a choice, with its reason. Revisit one only if the reason no longer holds.

Destructive admin changes (deleting a company, investor, entity, commitment, deal or dated LP positions, removing a member, unposting, reversing or voiding an entry, reopening periods, merging) are tools, offered when the deployment sets `AGENT_DESTRUCTIVE_ACTIONS=true` and always staged for an admin. Secrets go in the deployment's environment; `environment_status` says which are set, and `update_fund_connections` sets the non-secret provider choices.

| Area | Action | Reason |
|---|---|---|
| Settings | Delete all fund data | Irreversible. Not offered even with `AGENT_DESTRUCTIVE_ACTIONS=true` |
| Settings | Set AI provider keys, outbound email keys, Google OAuth secret, inbound webhook secrets | Credentials never pass through a chat; set them in the environment |
| Settings | Analytics IDs and custom head script | The head script injects code into every page |
| Settings | Generate or revoke the public deal submission link | Mints a bearer-style URL shown once |
| Settings | File storage provider | Tied to the Google Drive OAuth connection, which is browser-only |
| Settings | Connect a deal connector, linked sign-ins, connected apps | OAuth consent happens in the browser |
| Settings | Fund logo, sign-in screen, theme, own nav layout | Cosmetic; image payloads |
| Portfolio | Save email attachments to Google Drive | Needs the fund's Google OAuth; an assistant has its own Drive connector |
| LP relations | Sort a batch of uploaded onboarding documents | Browser upload batch |
| Portal (LP) | Upload or withdraw an onboarding document | A file is not something to hand an assistant |
| Portal (LP) | Give e-K-1 delivery consent | Legal consent given by the person |
| Portal (LP) | Remove an authorized user on my account | Access control; `request_authorized_user` asks the fund to add one |

## Known differences

These behave differently on purpose and are not gaps.

| Area | Action | In the app | Headless |
|---|---|---|---|
| LP capital | Enter, verify or reveal partners' bank details | A person enters them, verifies them on a callback and can reveal them | `lp_bank_details` returns them masked, and `request_bank_details` asks partners to enter their own. Bank details are paid against, so they stay with a person on a callback |

## Closed on 2026-12-16

Quick wins: each tool wraps the function its route already calls, with the route's domain, and has its route/tool pair in `tests/three-door-parity.test.ts`.

- **Books:** `entity_status` (the status page's needs-attention list, each issue linked to the page that fixes it on that entity, with the administrator-review issue only for a caller who can see LP capital, as on the page), `firm_drafts` (every draft waiting to post across the entities the caller can see, management companies only with that grant), `create_suggested_drafts` (the Close page's suggested entries for the open months: a dry run lists them, ids make them as drafts).
- **Portfolio:** `company_notes` (a company's notes as its page lists them, including notes elsewhere that @mention it, cut to the caller's entities), `add_company_metric`, `update_company_metric`, `delete_company_metric` (KPI definitions, through the same `lib/metrics/definitions.ts` the company page's metric form now uses; a metric with values is deleted only with `delete_values`). `company_metrics` now gives each metric's id, slug, value type, cadence and whether it is active.
- **Firm-wide reads:** `firm_overview` (the firm landing, `backlog` for unbooked investment transactions), `firm_bank` (open bank rows across entities), `entity_family` (an entity group's members and intercompany balances; without a group, the groups), under the landings' rules: the caller's entities only, management companies only with that grant.
- **Close:** `period_entries` (what a closed period allocated, read back from the ledger).
- **Bank rows:** `unpost_bank_transaction` (a posted bank row back to unposted, with a reason; on both doors only an admin or the person who made the entry, the same rule the journal's unpost now has; an investment row refused, as on the Bank page), and `ignore_bank_transaction` takes a reason, with which it also ignores a posted row (its entry voided). Both through `lib/accounting/bank-actions.ts`, which the Bank route now calls.
- **Entity settings:** `entity_call_settings` and `set_entity_call_settings` (wire instructions and the call-notice period, through `lib/accounting/vehicle-call-settings.ts`; changing the notice period is admin-only, as on the web).
- **Inbound reviews:** `resolve_email_reviews` (approve or dismiss every pending review for one email, through `lib/review/email-bulk.ts`), and `review_queue` takes `email_id` to list one email's reviews.
- **Statements:** `financial_statements_workbook` (the statement workpaper .xlsx as an hour-long download link, built by the same `lib/reports/statement-workbook-document.ts` the Statements export now uses).
- **Company upkeep:** `edit_company_note` (author only), `delete_company_note` (author or admin), `company_summary`, `clear_company_summary`, through `lib/notes/edit.ts` and `lib/companies/summary-store.ts`, which the routes now share.

## Shipped with their tools since 2026-11-30

These features arrived after the audit with app and MCP support together, so they add no rows above. Rows they touch (the Slack bot token, connecting Outlook) are listed as known differences.

- **Checklists:** `checklist_templates`, `checklist_template_save`, `checklists`, `checklist_start`, `checklist_update_item`, `checklist_run_checks`, `checklist_review`.
- **Digests and Slack:** `digest`, `digest_settings`, `set_digest_settings`, `send_digest_now`, `link_slack`, `slack_settings`, `set_slack_settings`, with `weekly_digest` and `set_weekly_digest`.
- **Mailbox reading:** `mailbox_status`, `mailbox_check`, `mailbox_backfill`, `mailbox_disconnect`, `set_mailbox_reading`. Connecting a mailbox is a Google or Microsoft sign-in in the browser, as connecting Outlook for sending is.
- **Monitoring:** `company_contacts`, `company_contacts_save`, `metric_completeness`, `company_news`, `valuation_support`, `valuation_support_pack`; unusual-value checks through `setup_fund`.
- **Wallets and tokens:** the `crypto_*` tools listed under Portfolio above, plus `crypto_stablecoin_allocations` and `crypto_stablecoin_allocation_save`.
- **Holdings:** `convert_to_basis_reclass`; in-kind links on `record_investment` and `update_investment`; refunds on `record_fund_notice` and `update_fund_notice`.
- **Entities and invoices:** mailing addresses on `entity_profile` and `set_entity_profile`; `partnership_invoice_pdf`; `edit_partnership_invoice` with billed dates and `refreshAddresses`.
- **Deal screening skill:** `deals_screen` (the deal page's Run screen), `deals_screen_status` (its Screen card), `deals_screening_skill_save` (Settings → Deal screening: upload, turn off, default owner; admin-only on both), plus `deals_screening_skill` and `deals_save_screen`, which let an assistant run the skill itself and have no app counterpart. Intake webhooks (Settings → Deal screening): `deals_intake_sources` and `deals_intake_source_save`, admin-only on both. Affinity write-back: `deals_affinity_writes` and `deals_affinity_write_decide` (the Screen card's Affinity panel: Approve and post, Reject), `deals_affinity_settings` and `deals_affinity_settings_save` (Settings → Deal screening → Affinity write-back; admin-only on both).
- **Memo agent:** `diligence_job_status` starts a job left queued, as the deal page's Start now does. Tools that call the fund's model take `runner: "assistant"`, which has no app counterpart: it lets the assistant do the work instead of the fund's key.

## Closed on 2026-11-30 (this pass)

Each tool calls the same `lib` function as its route (moved out of the route where it lived there), carries the route's domain and feature, and is admin-only where the route is. Each write, and each read that mirrors a GET, has its route/tool pair in `tests/three-door-parity.test.ts`.

- **Tax:** `tax_year_status`, `close_tax_year`, `reopen_tax_year`, `k_one_packages`, `generate_k_one_package`, `finalize_k_one_package`, `amend_k_one_package`, `k_one_delivery_plan`, `state_tax_worklist`, `tax_forms`, `realized_gains`. The K-1 tools also need GP economics read, as the K-1 routes check.
- **LP relations:** `lp_messages`, `lp_message_reply`, `lp_message_status`, `lp_onboarding`, `lp_onboarding_review`, `lp_onboarding_set_kinds`, `lp_onboarding_request` (preview runs at once, the send waits for approval), `lp_live_report_sharing`, `lp_share_live_report`, `lp_live_report_settings`, `set_lp_live_report_settings`, `lp_documents`, `lp_delete_document`.
- **GP economics:** `gp_economics`, `set_gp_member_weights`, `record_carry_payment`, `link_carry_payment`, `delete_carry_payment`, `carry_escrow`, `record_carry_escrow`, `delete_carry_escrow`, `portfolio_fees`, `record_portfolio_fee`, `delete_portfolio_fee`.
- **Books:** `vendors`, `save_vendor`, `update_vendor`, `vendor_payments`, `update_account`; `list_journal` takes status, search, adjusting, the tax book and one entry by id; `post_entry` takes vendor, reference and adjusting.
- **Calls and distributions:** `issue_capital_call` takes per-LP lines (a per-LP call, each line checked against the partner's uncalled commitment), charges collected with the call and payments already received, and applies advances as the Capital calls page does; `declare_distribution` takes hand-typed per-LP lines, deductions, payments already made and the K-1 character.
- **Management company:** `manco_overview`, `intercompany_charges`, `record_intercompany_charge`, `settle_intercompany_charge` (only a charge this management company is party to).
- **Carry and closings:** `deal_carry`; `lp_closings`, `add_lp_closing`, `update_lp_closing`, `delete_lp_closing`.
- **K-1 delivery:** `record_k_one_consent` (the fund's record, never a consent trail), `deliver_k_one` (admin-only, the served vehicle's packages only).
- **Notices, receipts and statements:** `preview_call_notices` and `publish_call_notices` take email, as the distribution notices do; `preview_call_receipts` and `send_call_receipts`; `preview_lp_statements_publish` and `publish_lp_statements` (admin-only to approve, refused for a period not closed and approved unless `force`). Each send is staged with a preview token and runs on the Chromium-bundled route, refusing if anything it was approved on has changed.

## Closed since the 2026-10-14 audit

The earlier file listed each of these as a gap or partial. They now have tools.

- **Ledger and close:** `preview_close`, `approve_close`, `edit_draft_entry`, `unpost_entry`, `reverse_entry`, `void_entry`, `discard_drafts`, `post_drafts`, `reopen_period`, `export_ledger_text`, `close_bundle`, `verify_audit_trail`, `list_runs`, `undo_run`, `recurring_entries`, `update_recurring_entries`, `preview_recurring_entry`.
- **Statements and performance:** `show_financial_statements` and `financial_statements_pdf` take a period and include cash flows, partners' capital and the schedule of investments; `fund_performance` is LP-only, from the books, with an as-of IRR; `fund_performance_pdf`, `ilpa_performance`, `ilpa_reporting_template`, `ilpa_notice_data`.
- **Bank:** `ignore_bank_transaction`, `restore_bank_transaction`, `link_bank_transaction`, `book_distribution_from_bank`, `auto_match_bank_capital`, `bank_call_candidates`, `set_bank_transaction_account`, `bank_reconciliation`.
- **Statement review:** `statement_review_run`, `_extract`, `_findings`, `_note`, `_sign_off`, `_export`, `_settings`, `_settings_save`.
- **Letter reconciliation:** `letter_reconciliation`, `letter_reconciliation_result`, `explain_reconciliation_break`, `letter_figure_set`, `letter_check_settings`, `letter_check_settings_save` (the letter page's Reconciliation panel).
- **Letter verification:** `lp_letter_verify`, `lp_letter_verification` (the letter page's Verification panel).
- **Letter templates:** `lp_letter_template_save` (the LP Letters page's template editor: structure, voice, examples, house rules, derived figures).
- **Capital, distributions and fees:** `declare_distribution`, `preview_distribution`, `void_distribution`, `distribution_sign_off`, `distribution_workbook`, `distribution_payout_sheet`, `preview_distribution_notices`, `publish_distribution_notices`, `issue_capital_call`, the proposed-call tools, `capital_settlements`, `review_capital_settlement`, `fee_schedule`, `set_fee_schedule`, `fee_periods`, `update_fee_periods`, `fee_invoice_pdf`, `partnership_invoice_pdf`, `forecast_set_fee_link` (`active: false` retires a link), `credit_facilities`, `set_credit_facility`, `record_facility_event`, `recycling`, `set_recycling_terms`, `record_recycling`.
- **Carry and GP links:** `waterfall_terms`, `set_waterfall_terms`, `extract_lpa_terms`, `allocation_terms`, `set_allocation_terms`, `gp_links`, `set_gp_link`, `remove_gp_link`.
- **Tax:** `tax_adjustments`, `post_tax_adjustments`, `holding_k_ones`, `mark_holding_k_one`, `tax_package_zip`, `schedule_k_pdf`.
- **Administrator figures:** `admin_pulls`, `pull_admin_figures`, `stage_admin_figures`, `set_vehicle_record_source`, `record_fund_figures`, `reconcile`, `lp_reconcile_snapshot`.
- **LP relations:** portal accounts, invites and authorized users, `lp_announce`, `lp_send_item`, `lp_portal_settings`, `lp_delivery_log`, `lp_change_requests`, `lp_change_request_decide`, `lp_bank_details`, `request_bank_details`, `lp_report_card_pdf`, `lp_report_cards_zip`, `lp_add_document`, `lp_update_profile`.
- **LP letters:** `lp_letter_export` (Word, PDF, Markdown), `lp_letter_add_chart`, `lp_letter_chart`, `lp_import_letter`, `lp_letter_profile_get`, `lp_letter_profile_save`, `lp_share_letter`, `lp_letter_brief`.
- **Portfolio:** `update_company` (every field but the Drive folder), `set_holding_type`, `record_nav_statement`, `record_fund_notice`, `update_fund_notice`, `fund_register`, `clear_fund_register`, `recalculate_fund_distributions`, `delete_fund_holding`, `mark_status`, `transfer_cost`, `convert_to_cost_transfer`, `set_round_terms`, `move_investment`, `delete_investment`, `merge_companies`, `list_company_documents`, `read_company_document`, `add_company_document`, `reprocess_company_update`, `company_generate_summary`, `portfolio_import_preview`.
- **Records and audit:** `audit_log`, `audit_settings`, `file_to_record`, `read_record`.
- **Custom views and dashboards:** `list_custom_views`, `preview_custom_view`, `save_custom_view`, `open_custom_view`, `export_custom_view`, `delete_custom_view`, `get_custom_view_spec`, and `help` with the starter views.
- **Diligence:** `diligence_memo_export` (Word, Markdown), `diligence_memo_settings` and `_save` (design template, per-deal sections, guidance and persona, schemas), `diligence_memo_voice`, `_learn`, `_save`, `diligence_import_memo`, `diligence_rounds`, `diligence_round_save`, `diligence_resolve_attention`, `diligence_add_research`, and the keyless stage tools.
- **Settings:** `update_fund_connections` (AI provider and models, email providers and sender), `environment_status`, `setup_fund` `featureAccess`, `remove_member`.
