// Pure metadata for the PORTFOLIO agent tools — companies, investments, performance,
// LPs. NO server imports, so this is safe in client components (the Settings key UI
// lists it). Handlers live in portfolio-tools.ts.
//
// These are fund-scoped, not vehicle-scoped: a company can sit in more than one
// vehicle, and "how is the portfolio doing" is a question about the fund. Ledger tools
// are the opposite — every one of them operates on a single set of books. That's the
// `domain` flag, and it's why the dispatcher only injects a `vehicle` argument into
// ledger tools.

import { RUNNER_INPUT } from '@/lib/ai/assistant-run'
import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { UPLOADED_FILES_SCHEMA } from './upload-tools-manifest'
import { KEYLESS_TOOL_MANIFEST } from './keyless-tools-manifest'

/** Transaction types the agent tools record, or change a row to. An escrow_receipt is the cash release of
 * an exit's escrow holdback (Dr cash / Cr 1350); income and split rows have their own tools. */
export const RECORDABLE_TXN_TYPES = ['investment', 'unrealized_gain_change', 'proceeds', 'escrow_receipt', 'round_info'] as const

const EMPTY_SCHEMA = { type: 'object', properties: {}, additionalProperties: false }

/** Optional vehicle filter — narrows to one vehicle rather than scoping the call to it. */
const VEHICLE_FILTER = { type: 'string', description: 'Optional: only companies/positions in this vehicle (portfolio_group).' }
const COMPANY = { type: 'string', description: 'Company id, or the company name (matched case-insensitively).' }

export const PORTFOLIO_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'list_vehicles',
    description: "List the fund's investment vehicles (funds, SPVs, GP entities) with their kind.",
    scope: 'read',
    domain: 'portfolio',
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: 'list_companies',
    description: 'List portfolio companies with stage, industry, status, and which vehicles hold them.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE_FILTER,
        status: { type: 'string', description: 'Optional: active | exited | written_off' },
        q: { type: 'string', description: 'Optional: match on company name or industry.' },
      },
    },
  },
  {
    name: 'company_detail',
    description: 'One company in full: overview, founders, why we invested, stage, industry, status, which optional page sections it shows (page_sections: metrics, AI analyst, price feed; update_company changes them), and its investment summary (cost, fair value, MOIC, ownership, rounds).',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { company: COMPANY, vehicle: VEHICLE_FILTER },
      required: ['company'],
    },
  },
  {
    name: 'list_investments',
    description: 'The raw investment transactions (purchases, marks, FX revaluations, proceeds) for a company, or for a whole vehicle.',
    scope: 'read',
    domain: 'portfolio',
    // Same switch its web equivalent (api/portfolio/investments) names. Without it, hiding the
    // Investments feature wouldn't apply over MCP.
    accessFeature: 'investments',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'Optional: company id or name. Omit to get every transaction in the vehicle.' },
        vehicle: VEHICLE_FILTER,
      },
    },
  },
  {
    name: 'portfolio_summary',
    description: 'Every position (companies, fund holdings and digital assets, as the Portfolio page shows them) with cost, fair value, unrealized gain, MOIC and % of the portfolio, plus fund totals. Each position has `kind` company, fund or crypto; a fund holding also has commitment, called, unfunded and its NAV date, and, as of `as_of`, the manager\'s NAV at the latest mark on or before it (navAtMark, markDate), the value carried then (carryingValue: that NAV plus cash flows since) and valuationStatus (statement: a statement dated that day is on file; prior: rolled forward from an earlier one; mark_only: no statement document behind the mark). A digital asset has its units and price. This is the schedule of investments as the tracker sees it. For when each was last marked, use mark_status.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE_FILTER,
        as_of: { type: 'string', description: 'Optional ISO date — value the portfolio as of then rather than today.' },
      },
    },
  },
  {
    name: 'fund_performance',
    description:
      'Fund-level performance per vehicle, net to the LPs (LP-class partners only, after the GP\'s accrued carry): committed, ' +
      'called, distributed, NAV, DPI, RVPI, TVPI and the net LP IRR, from the ' +
      'books as of `as_of` (default: everything posted). `whole_fund` is every partner, the GP included, so gross of carry; ' +
      '`carry_accrued` is the carry accrued to the GP. `basis` says when a vehicle falls back to imported balances. Also ' +
      '`reported`: the latest figures the fund administrator reports, recorded with record_fund_figures, each with its source ' +
      'and date. When both are there, the reported ones are what investors are told.',
    scope: 'read',
    domain: 'portfolio',
    // Committed / called / distributed / NAV, read straight from the LP register — the fund's
    // financial position, not the portfolio's. Its route sibling (/api/accounting/fund-economics)
    // is gated `accounting`, and this must match: `portfolio` has no fund-level switch, so
    // leaving it there served the books to any member even with accounting switched off.
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: VEHICLE_FILTER,
        as_of: { type: 'string', description: 'ISO date (YYYY-MM-DD); figures as of that day. Default: everything posted.' },
      },
    },
  },
  {
    name: 'record_fund_figures',
    description:
      "Record a vehicle's performance figures as another system reports them (the fund administrator's net TVPI, DPI and IRR, " +
      'say), as of a date, naming the source. They are stated, never computed: the investor letter brief takes them exactly as ' +
      'recorded for the quarter end, and fund_performance shows them. Read them from the source as of the quarter-end date, ' +
      'whether or not the quarter is closed; never work one out from other figures. A figure already recorded for that date, ' +
      'metric and basis is replaced.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: { type: 'string', description: 'The vehicle (entity) name, from list_vehicles.' },
        as_of: { type: 'string', description: 'The date the figures are as of (YYYY-MM-DD), normally the quarter end.' },
        source: { type: 'string', description: 'The system the figures come from, as the letter may name it.' },
        figures: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              metric: { type: 'string', enum: ['tvpi', 'dpi', 'rvpi', 'irr', 'moic'] },
              basis: { type: 'string', enum: ['net', 'gross'], description: 'Default net.' },
              value: { type: 'string', description: 'As the source states it: "1.16x", "4.73%". An IRR may also be a fraction (0.0473).' },
              note: { type: 'string' },
            },
            required: ['metric', 'value'],
          },
        },
      },
      required: ['vehicle', 'as_of', 'source', 'figures'],
    },
  },
  {
    name: 'company_metrics',
    description: 'The KPI time series tracked for a company (ARR, headcount, runway, whatever the fund records), with each metric\'s id, slug, value type, cadence and whether it is active.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { company: COMPANY },
      required: ['company'],
    },
  },
  {
    name: 'list_lps',
    description: 'LP positions per vehicle: commitment, paid-in, distributions, NAV and multiples for each partner.',
    scope: 'read',
    domain: 'portfolio',
    // Named partners and their commitments. Dispatched as a portfolio tool (fund-scoped, no
    // vehicle injection), but it is LP capital for access — the two fields answer different
    // questions.
    accessDomain: 'lp_capital',
    inputSchema: {
      type: 'object',
      properties: { vehicle: VEHICLE_FILTER },
    },
  },
  {
    name: 'get_updates',
    description:
      "Portfolio-reporting updates (what companies sent us: the email plus extracted attachment text). " +
      "One composable retrieval: list a company's history, search across updates with words or \"quoted phrases\", " +
      'or take each company\'s LATEST update only (mode latest_per_company — current state, never an old mention). ' +
      'Results are excerpts with source locators (page, slide, sheet/rows, section), exact match counts, a cursor, ' +
      'and extraction warnings — treat a partial/failed extraction as "could not read", not "did not mention". ' +
      'Pass ids: [update_id] for the full body and attachment text of specific updates, or artifact: { id, offset } ' +
      'to page through one long attachment. Text is cut to max_chars and every cut is marked.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        query: { type: 'string', description: 'Words, "quoted phrases", OR alternatives, -negations. Identifiers and figures fall back to exact substring matching.' },
        mode: { type: 'string', enum: ['list', 'search', 'latest_per_company'], description: 'list = newest first with a short preview (default without a query); search = ranked matches (default with a query); latest_per_company = each company\'s most recent update, optionally filtered by query.' },
        since: { type: 'string', description: 'Inclusive ISO date YYYY-MM-DD' },
        until: { type: 'string', description: 'Inclusive ISO date YYYY-MM-DD' },
        order: { type: 'string', enum: ['relevance', 'newest'] },
        match: { type: 'string', enum: ['auto', 'lexical', 'exact'], description: 'auto (default) tries word matching then exact substring.' },
        limit: { type: 'number', description: 'Updates per page (1-100; default 10, 50 for latest_per_company)' },
        cursor: { type: 'string', description: 'next_cursor from a previous call' },
        ids: { type: 'array', items: { type: 'string' }, description: 'Full retrieval of up to 10 update ids (body + attachment text)' },
        artifact: {
          type: 'object',
          properties: { id: { type: 'string' }, offset: { type: 'number' } },
          description: 'Read one attachment\'s complete extracted text from a character offset',
        },
        max_chars: { type: 'number', description: 'Character budget for returned text (500-60000; default 12000)' },
      },
    },
  },
  {
    name: 'record_investment',
    description:
      'Record a portfolio transaction (investment | unrealized_gain_change | proceeds | escrow_receipt | round_info). ' +
      'Also books the journal entry it implies in that vehicle\'s ledger: a mark (no cash) posts; a purchase, exit or cash income drafts and posts when matched to its bank transaction. ' +
      'For an FX revaluation set valuation_change_source="fx" and supply fx_rate/prior_fx_rate/original_position_value. ' +
      'For an exit, proceeds_received is the GROSS realized (escrow included) and proceeds_escrow the part of it held back: ' +
      'the entry books gross − escrow to cash, the escrow to 1350 escrow receivable, and gross − cost_basis_exited as realized gain. ' +
      'When that escrow is paid out later, record an escrow_receipt with proceeds_received = the cash released and the exit\'s round_name: ' +
      'it books Dr cash / Cr 1350 and moves no cost. Anything paid beyond the escrow held is extra gain: record it as proceeds with cost_basis_exited 0.',
    scope: 'write',
    domain: 'portfolio',
    accessFeature: 'investments',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        vehicle: { type: 'string', description: 'The vehicle (portfolio_group) the transaction belongs to. Required for it to reach the ledger.' },
        transaction_type: { type: 'string', enum: [...RECORDABLE_TXN_TYPES] },
        transaction_date: { type: 'string', description: 'ISO date YYYY-MM-DD' },
        round_name: { type: 'string' },
        investment_cost: { type: 'number', description: 'investment: amount invested' },
        shares_acquired: { type: 'number' },
        share_price: { type: 'number' },
        unrealized_value_change: { type: 'number', description: 'unrealized_gain_change: the fund-currency value change' },
        current_share_price: { type: 'number' },
        cost_basis_exited: { type: 'number', description: 'proceeds: cost basis coming off the books' },
        proceeds_received: { type: 'number', description: 'proceeds: GROSS proceeds realized at the exit, INCLUDING any amount held back in escrow (not the cash received). Cash booked = proceeds_received − proceeds_escrow' },
        proceeds_escrow: { type: 'number', description: 'proceeds: the part of proceeds_received held back in escrow (a receivable, booked to 1350). Part of the gross, never added to it; must not exceed proceeds_received' },
        consideration_in_kind: { type: 'number', description: 'Paid in securities, not cash. proceeds: the part of proceeds_received the buyer paid in its own shares (an acquisition paid in stock), realized at fair value. investment: the part of investment_cost paid with those shares (record the shares received as an investment on the same day). Both settle through 1360, with no cash leg' },
        valuation_change_source: { type: 'string', enum: ['mark', 'fx', 'quote', 'nav'], description: "'fx' books the change as a currency translation, not investment performance; 'quote' and 'nav' are a quoted price and a manager's NAV, booked as a mark" },
        original_currency: { type: 'string' },
        fx_rate: { type: 'number' },
        prior_fx_rate: { type: 'number' },
        original_position_value: { type: 'number', description: 'Position value in its own currency — held constant across an FX revaluation' },
        notes: { type: 'string' },
        security_type: { type: 'string', description: "The instrument: e.g. 'convertible_note', 'safe', 'preferred', 'common'." },
        interest_rate: { type: 'number', description: 'Convertible note: annual simple rate as a fraction (0.06 = 6%). The close accrues interest on it until conversion or maturity.' },
        maturity_date: { type: 'string', description: 'Convertible note: YYYY-MM-DD. Interest stops here if the note has not converted.' },
        interest_start_date: { type: 'string', description: 'Convertible note: YYYY-MM-DD. The first day interest accrues, when the note\'s terms start interest on a day other than the transaction date. Omit to accrue from the transaction date.' },
        converts_from_txn_id: { type: 'string', description: 'investment: the SAFE or note transaction this priced round converts (list_investments gives the id). No cash moves; the note\'s cost carries into the new shares.' },
        in_kind_from_txn_id: { type: 'string', description: 'investment paid in kind: the proceeds (exit) transaction whose in-kind consideration paid for it (list_investments gives the id). Set consideration_in_kind on both. Linked, the value counts once in the fund: the exited holding is credited with it, this holding carries it as basis, and neither counts it as new money invested or cash realized.' },
        interest_converted: { type: 'number', description: 'investment converting a note: the accrued interest that converted into shares.' },
      },
      required: ['company', 'transaction_type', 'transaction_date'],
    },
  },
  {
    name: 'update_investment',
    description:
      'Correct a recorded portfolio transaction (list_investments gives its id): change only the fields you pass. ' +
      'Its journal entry is retracted and re-derived from the new values, as an edit on the company page does. ' +
      'To turn a mark into an FX revaluation, pass valuation_change_source="fx" with fx_rate/prior_fx_rate/original_position_value/original_currency. ' +
      'proceeds_received on an exit is the GROSS realized, escrow included; proceeds_escrow is the part of it held back (cash booked = gross − escrow). ' +
      'Refused for a transaction in a closed period or one the fund register owns.',
    scope: 'write',
    domain: 'portfolio',
    accessFeature: 'investments',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        transaction_id: { type: 'string', description: 'The transaction id, from list_investments.' },
        vehicle: { type: 'string', description: "The transaction's vehicle (portfolio_group)." },
        transaction_type: { type: 'string', enum: [...RECORDABLE_TXN_TYPES] },
        transaction_date: { type: 'string', description: 'ISO date YYYY-MM-DD' },
        round_name: { type: 'string' },
        notes: { type: 'string' },
        investment_cost: { type: 'number' },
        shares_acquired: { type: 'number' },
        share_price: { type: 'number' },
        unrealized_value_change: { type: 'number', description: 'unrealized_gain_change: the fund-currency value change' },
        current_share_price: { type: 'number' },
        cost_basis_exited: { type: 'number' },
        proceeds_received: { type: 'number', description: 'proceeds: GROSS proceeds realized at the exit, INCLUDING any amount held back in escrow (not the cash received). Cash booked = proceeds_received − proceeds_escrow' },
        proceeds_escrow: { type: 'number', description: 'proceeds: the part of proceeds_received held back in escrow (a receivable, booked to 1350). Part of the gross, never added to it; must not exceed proceeds_received' },
        consideration_in_kind: { type: 'number', description: 'Paid in securities, not cash. proceeds: the part of proceeds_received the buyer paid in its own shares (an acquisition paid in stock), realized at fair value. investment: the part of investment_cost paid with those shares (record the shares received as an investment on the same day). Both settle through 1360, with no cash leg' },
        valuation_change_source: { type: 'string', enum: ['mark', 'fx', 'quote', 'nav'] },
        original_currency: { type: 'string' },
        fx_rate: { type: 'number' },
        prior_fx_rate: { type: 'number' },
        original_position_value: { type: 'number', description: 'Position value in its own currency — held constant across an FX revaluation' },
        security_type: { type: 'string', description: "The instrument: e.g. 'convertible_note', 'safe', 'preferred', 'common'." },
        interest_rate: { type: 'number', description: 'Convertible note: annual simple rate as a fraction (0.06 = 6%). The close accrues interest on it until conversion or maturity.' },
        maturity_date: { type: 'string', description: 'Convertible note: YYYY-MM-DD. Interest stops here if the note has not converted.' },
        interest_start_date: { type: 'string', description: 'Convertible note: YYYY-MM-DD. The first day interest accrues, when the note\'s terms start interest on a day other than the transaction date. Omit to accrue from the transaction date.' },
        converts_from_txn_id: { type: 'string', description: 'investment: the SAFE or note transaction this priced round converts (list_investments gives the id). No cash moves; the note\'s cost carries into the new shares.' },
        in_kind_from_txn_id: { type: 'string', description: 'investment paid in kind: the proceeds (exit) transaction whose in-kind consideration paid for it (list_investments gives the id). Set consideration_in_kind on both. Linked, the value counts once in the fund: the exited holding is credited with it, this holding carries it as basis, and neither counts it as new money invested or cash realized.' },
        interest_converted: { type: 'number', description: 'investment converting a note: the accrued interest that converted into shares.' },
        document_id: { type: ['string', 'null'], description: "The document the figure comes from (list_company_documents): a valuation, a board deck, a round's closing papers. Null unlinks. On its own it changes no figure and leaves the journal entry alone." },
      },
      required: ['company', 'transaction_id'],
    },
  },
  {
    name: 'set_round_terms',
    description:
      'Record the terms of the financing round an investment was made in, on its transaction (list_investments gives the id): ' +
      'the round size, the valuation and whether it is pre-money, post-money or a cap, the lead, the security, a discount and the ' +
      "fund's rights. They replace what was stored; pass none to clear them. Descriptive only: nothing in the ledger, the marks " +
      "or the returns changes. An investor letter's brief states them for the quarter's new investments.",
    scope: 'write',
    domain: 'portfolio',
    accessFeature: 'investments',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        transaction_id: { type: 'string', description: 'The investment (or round) transaction, from list_investments.' },
        round_size: { type: 'number', description: 'The whole round, all investors together.' },
        valuation: { type: 'number' },
        valuation_basis: { type: 'string', enum: ['pre_money', 'post_money', 'cap'] },
        currency: { type: 'string', description: "ISO code, when the round was priced in another currency than the fund's." },
        lead: { type: 'string', description: 'The lead investor, as a letter may name it.' },
        security: { type: 'string', description: 'e.g. "Series A preferred", "SAFE", "convertible note".' },
        discount_pct: { type: 'number', description: 'A SAFE or note discount, in percent.' },
        rights: { type: 'string', description: 'e.g. "pro rata, board seat, information rights".' },
        notes: { type: 'string' },
      },
      required: ['company', 'transaction_id'],
    },
  },
  {
    name: 'delete_investment',
    description:
      'Delete a recorded portfolio transaction (list_investments gives its id) and retract its journal entry, as a delete on the company page does. ' +
      'Refused for a transaction in a closed period, one the fund register owns, or a SAFE/note a conversion depends on.',
    scope: 'write',
    domain: 'portfolio',
    accessFeature: 'investments',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        transaction_id: { type: 'string', description: 'The transaction id, from list_investments.' },
        vehicle: { type: 'string', description: "The transaction's vehicle (portfolio_group)." },
      },
      required: ['company', 'transaction_id'],
    },
  },
  {
    name: 'submit_company_update',
    description:
      "Hand the fund a portfolio company's update: a quarterly letter, board deck or KPI sheet. Pass the text you have, " +
      'and/or files (up to 5: PDF, Word, Excel, PowerPoint, CSV, text, images): upload each with company_update_upload_url and ' +
      'pass uploaded_files (up to 25 MB each; never ask the person to paste a file into chat), or send one under 3 MB you ' +
      'already hold as base64 in files. It runs the same ' +
      'pipeline as an emailed update: matched to the company (name it if you know it), kept on the company\'s Updates, ' +
      'its KPIs recorded as metric values, and anything uncertain sent to the review queue. Returns what was recorded and what needs review.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        runner: RUNNER_INPUT,
        company: { ...COMPANY, description: 'Company id or name. Omit to let the app identify it from the content.' },
        subject: { type: 'string', description: 'A title, e.g. "Acme Q3 2026 investor update".' },
        text: { type: 'string', description: 'The update\'s text (up to 100,000 characters).' },
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: { filename: { type: 'string' }, content_base64: { type: 'string' } },
            required: ['filename', 'content_base64'],
          },
        },
        uploaded_files: UPLOADED_FILES_SCHEMA('company_update_upload_url', 'up to 25 MB each'),
      },
    },
  },
  {
    name: 'company_update_status',
    description:
      'What became of a company update handed over with submit_company_update: still processing, done or failed, the company ' +
      'it was matched to, the KPIs recorded and anything sent for review. Pass the job_id it returned.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: { type: 'object', properties: { job_id: { type: 'string', description: 'The job id a tool returned (its job.id).' } }, required: ['job_id'] },
  },
  {
    name: 'reprocess_company_update',
    description:
      'Run the update pipeline again on a saved company update, as the Emails page\'s Reprocess button does: after a file was ' +
      'added to it with add_email_attachment, after a failure, or when the company\'s details or KPIs should be read again. ' +
      'The KPIs and review items the last run recorded from it are replaced; the company it is filed under is kept. Pass ' +
      'the update: its source_email_id from get_updates, or the job id submit_company_update returned. Returns what was ' +
      'recorded and what needs review, or a job to check with company_update_status if it takes longer.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        update: { type: 'string', description: 'The saved update: source_email_id from get_updates, its update id, or a company_update job id.' },
      },
      required: ['update'],
    },
  },
  {
    name: 'review_queue',
    description:
      'The open review queue: figures the update pipeline was unsure of (low confidence, a duplicate or ambiguous period, a new ' +
      'metric, a fund-holding proposal from a manager\'s email) and emails that need a person, as the Review page lists them. ' +
      'Each item has its id, issue type, the extracted value and the snippet it came from. Clear them with resolve_review.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 100.' },
        email_id: { type: 'string', description: 'Only the reviews from this inbound email.' },
      },
    },
  },
  {
    name: 'resolve_email_reviews',
    description:
      "Approve or dismiss every open review on one inbound email at once (the email page's Approve all and Dismiss all). " +
      'approve_all accepts the extracted values as they stand; dismiss_all rejects them, writing nothing. Only reviews you can ' +
      'see are touched. Fund-holding proposals stay open on approve_all (approve each with resolve_review, which writes the ' +
      'register), and on dismiss_all unless you can change investments; leftOpen counts them. Check the reviews with ' +
      'review_queue (email_id) first, and ask the person before approving figures you have not checked.',
    scope: 'write',
    domain: 'portfolio',
    accessFeature: 'inbound',
    inputSchema: {
      type: 'object',
      required: ['email_id', 'action'],
      properties: {
        email_id: { type: 'string', description: "The inbound email's id (review_queue gives it on each review)." },
        action: { type: 'string', enum: ['approve_all', 'dismiss_all'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'resolve_review',
    description:
      'Resolve one review-queue item, as the Review page does: accepted (the extracted value stands, and a duplicate or ambiguous ' +
      'period value is recorded), rejected (dismissed, nothing written), or manually_corrected with resolved_value (the corrected ' +
      'figure is recorded). A fund-holding proposal is approved with accepted, optionally with edits (field corrections) and ' +
      'vehicleId when it names no entity; approving it writes the NAV statement or notice it proposes. Ask the person before ' +
      'accepting a figure you have not checked against its source.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      required: ['review_id', 'resolution'],
      properties: {
        review_id: { type: 'string', description: 'The item id from review_queue.' },
        resolution: { type: 'string', enum: ['accepted', 'rejected', 'manually_corrected'] },
        resolved_value: { type: 'string', description: 'The corrected value, for manually_corrected.' },
        vehicleId: { type: 'string', description: 'Fund-holding proposals: the entity, when the review names none.' },
        edits: { type: 'object', description: 'Fund-holding proposals: corrections to the proposed fields.' },
      },
    },
  },
  {
    name: 'record_metric_value',
    description:
      "Set one KPI value for a portfolio company for a period, e.g. MRR for Q3 2026. Use company_metrics to see the company's metrics. " +
      'Replaces any value already recorded for that metric and period.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        metric: { type: 'string', description: 'The metric\'s name or slug (e.g. "MRR"), or its id.' },
        period: { type: 'string', description: '"Q3 2026", "Sep 2026", "2026-09" or "FY2025".' },
        value: { type: ['number', 'string'], description: 'A number, or text for a text metric.' },
        notes: { type: 'string' },
      },
      required: ['company', 'metric', 'period', 'value'],
    },
  },
  {
    name: 'create_company',
    description:
      'Add a portfolio company, seeded with the fund\'s default metrics. A member must name at least one of their entities (vehicles).',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        vehicles: { type: 'array', items: { type: 'string' }, description: 'The entities (portfolio groups) that hold it.' },
        stage: { type: 'string' },
        industry: { type: 'array', items: { type: 'string' } },
        overview: { type: 'string' },
        founders: { type: 'string' },
        why_invested: { type: 'string' },
        contact_emails: { type: 'array', items: { type: 'string' }, description: 'Addresses its updates come from, so emailed updates match it.' },
        aliases: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
      },
      required: ['name'],
    },
  },
  {
    name: 'company_notes',
    description:
      "Read the team's internal notes on a portfolio company, as its page shows them: notes written on it and notes on other " +
      'companies that @mention it, oldest first, each with its author, when it was written, whether it was edited, the entity ' +
      'it is for and whether you have read it. Only notes for entities you can see are listed.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'relationships',
    accessFeature: 'notes',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        limit: { type: 'integer', description: 'Only the newest this many notes (still listed oldest first). Default all.' },
      },
      required: ['company'],
    },
  },
  {
    name: 'edit_company_note',
    description:
      "Change the text of one of your own notes on a portfolio company (company_notes gives each note's id). Only the author " +
      'can edit a note.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'relationships',
    accessFeature: 'notes',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        note_id: { type: 'string', description: "The note's id, from company_notes." },
        content: { type: 'string', description: 'The new text, replacing the old.' },
      },
      required: ['company', 'note_id', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_company_note',
    description: 'Delete a note on a portfolio company: your own, or anyone\'s if you are an admin. company_notes gives each note\'s id.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'relationships',
    accessFeature: 'notes',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        note_id: { type: 'string', description: "The note's id, from company_notes." },
      },
      required: ['company', 'note_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_summary',
    description:
      "A portfolio company's stored AI summary, as its page shows it: the latest one with its period and when it was made, " +
      'and the earlier ones (history: true). Null when none has been made; company_generate_summary or company_save_summary make one.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        history: { type: 'boolean', description: 'Also list earlier summaries (up to 50). Default false.' },
      },
      required: ['company'],
      additionalProperties: false,
    },
  },
  {
    name: 'clear_company_summary',
    description: "Delete every stored AI summary of a portfolio company (the page's Clear), so the next one starts fresh.",
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { company: COMPANY },
      required: ['company'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_company_metric',
    description:
      'Start tracking a new KPI on a portfolio company (the metric definition, not a value): its name, unit, value type and ' +
      'reporting cadence. Record values with record_metric_value. Check company_metrics first so you do not add one it already ' +
      'tracks; a slug already used on the company is refused.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        name: { type: 'string', description: 'e.g. "Net burn".' },
        slug: { type: 'string', description: 'Optional key, unique on the company. Default: from the name ("net_burn").' },
        description: { type: 'string', description: 'What the metric measures. Empty clears it.' },
        unit: { type: 'string', description: 'Shown with each value, e.g. "$", "%", "people". Empty clears it.' },
        unit_position: { type: 'string', enum: ['prefix', 'suffix'], description: 'Where the unit goes. Default suffix.' },
        value_type: { type: 'string', enum: ['number', 'currency', 'percentage', 'text'], description: 'Default number.' },
        reporting_cadence: { type: 'string', enum: ['monthly', 'quarterly', 'annual'], description: 'How often the company reports it. Default monthly.' },
        currency: { type: 'string', description: 'ISO currency code for a currency metric, e.g. USD. Empty clears it.' },
        display_order: { type: 'integer', description: 'Position on the company page, lowest first.' },
      },
      required: ['company', 'name'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_company_metric',
    description:
      "Edit a company's KPI metric definition: rename it, change its unit, value type, cadence, currency or order, or set " +
      'active: false to stop asking for it while keeping its history. Send only the fields to change. Values already recorded ' +
      'are not touched.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        metric: { type: 'string', description: "The metric's name or slug, or its id (company_metrics lists them)." },
        name: { type: 'string' },
        slug: { type: 'string', description: 'Unique on the company.' },
        description: { type: 'string', description: 'What the metric measures. Empty clears it.' },
        unit: { type: 'string', description: 'Shown with each value, e.g. "$", "%", "people". Empty clears it.' },
        unit_position: { type: 'string', enum: ['prefix', 'suffix'], description: 'Where the unit goes. Default suffix.' },
        value_type: { type: 'string', enum: ['number', 'currency', 'percentage', 'text'], description: 'Default number.' },
        reporting_cadence: { type: 'string', enum: ['monthly', 'quarterly', 'annual'], description: 'How often the company reports it. Default monthly.' },
        currency: { type: 'string', description: 'ISO currency code for a currency metric, e.g. USD. Empty clears it.' },
        display_order: { type: 'integer', description: 'Position on the company page, lowest first.' },
        active: { type: 'boolean', description: 'false stops tracking it without deleting anything.' },
      },
      required: ['company', 'metric'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_company_metric',
    description:
      "Delete a company's KPI metric definition. One with recorded values is refused, saying how many, unless " +
      'delete_values: true, which deletes those values too; to keep the history, use update_company_metric with active: false instead.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        metric: { type: 'string', description: "The metric's name or slug, or its id." },
        delete_values: { type: 'boolean', description: 'Also delete its recorded values. Default false.' },
      },
      required: ['company', 'metric'],
      additionalProperties: false,
    },
  },
  {
    name: 'add_company_note',
    description:
      'Add an internal note on a portfolio company, as the person connected. @mentions of team members notify them. ' +
      'If the company is held by more than one of their entities, name the entity.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'relationships',
    accessFeature: 'notes',
    inputSchema: {
      type: 'object',
      properties: {
        company: COMPANY,
        content: { type: 'string' },
        vehicle: { type: 'string', description: 'The entity the note is for, by name, when more than one holds the company.' },
      },
      required: ['company', 'content'],
    },
  },
  ...KEYLESS_TOOL_MANIFEST,
]
