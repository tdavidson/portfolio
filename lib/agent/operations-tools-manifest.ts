// Pure metadata for the OPERATIONS tools: the facts and status a quarter-end runs on. Where each
// entity's close stands, whether the portfolio companies have reported, which filings are owed,
// what went to the LPs, and the entity's own reporting profile. NO server imports (the Settings
// key UI lists these). Handlers live in operations-tools.ts.
//
// None of these is a checklist. They read state the app already keeps, so an assistant asked to
// plan or chase a quarter-end works from the fund's records rather than from what the question
// happened to say.
//
// Two lists, because several of the tools act on ONE entity's books and the dispatcher resolves (and
// access-checks) that entity for them: ENTITY_OPERATIONS are ledger tools, `vehicle` injected by
// the registry. The rest are fund-wide reads with an optional entity filter.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { STRATEGIES } from '@/lib/vehicle-profile'
import { CA_NEXUS_OPTIONS, PROFILE_OPTIONS } from '@/lib/compliance/profile'

const QUARTER_END = {
  type: 'string',
  description: 'A quarter-end date (YYYY-MM-DD), e.g. 2026-09-30. Default: the latest quarter-end that has passed.',
}
const ENTITY_FILTER = { type: 'string', description: 'Optional: only this entity (fund or SPV), by name. Use list_vehicles to see them.' }

export const ENTITY_OPERATIONS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'entity_profile',
    description:
      "An entity's reporting profile: its strategy (venture, buyout, …), who administers its books (an outside " +
      "administrator's name, or In-house), and how many days after a quarter-end its LP reporting is due (quarterly, " +
      'and annual for the December quarter), and its mailing address (address: address_line1, address_line2, city, region, ' +
      'postal_code, country; null when none is set), which its documents print in the From and Bill-to blocks. ' +
      'Use it before planning a quarter-end instead of asking the user for these. ' +
      'A field that is null has not been set: ask, then save it with set_entity_profile.',
    scope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_entity_profile',
    description:
      "Set an entity's reporting profile and mailing address. Send only the fields to change. The same fields as the Edit " +
      'vehicle form in the app. address replaces the whole address: a field left out is cleared, country defaults to US, ' +
      'and null clears the address; it is what partnership invoices, fee invoices, notices, statements and letters print ' +
      'for the entity (an issued partnership invoice keeps the address it was issued with until reprinted with ' +
      'edit_partnership_invoice refreshAddresses). vehicles sets the same fields on several entities in one change with ' +
      'one approval (pass vehicle as one of them).',
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        strategy: { type: 'string', enum: [...STRATEGIES, ''], description: 'Empty string clears it.' },
        administrator: { type: 'string', description: 'The outside administrator\'s name, or "In-house". At most 200 characters; empty string clears it.' },
        lp_report_days_quarterly: { type: 'integer', description: 'Days after a quarter-end that quarterly LP reporting is due (1 to 365). Send null to clear it.' },
        lp_report_days_annual: { type: 'integer', description: 'Days after the December quarter-end that annual reporting is due (1 to 365). Send null to clear it.' },
        address: {
          type: ['object', 'null'],
          description: 'The mailing address, replaced whole. null clears it.',
          required: ['address_line1'],
          properties: {
            address_line1: { type: 'string', maxLength: 200, description: 'Street address. Required when any address field is set.' },
            address_line2: { type: 'string', maxLength: 200, description: 'Suite or floor. Optional.' },
            city: { type: 'string', maxLength: 100 },
            region: { type: 'string', maxLength: 100, description: 'State or province.' },
            postal_code: { type: 'string', maxLength: 20, description: 'Kept as text, so leading zeros survive.' },
            country: { type: 'string', description: 'ISO 3166-1 alpha-2, e.g. US. Default US.' },
          },
          additionalProperties: false,
        },
        vehicles: { type: 'array', items: { type: 'string' }, description: 'Optional: several entities by name, each set to the same fields in one change.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'approve_close',
    description:
      'Sign off the prepared close review of every closed period through a date: the second half of prepare and ' +
      'approve. The person who prepared a close cannot approve it while another member can do the books. ' +
      'Read close_status first and check its open review items with the user.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['through'],
      properties: {
        through: { type: 'string', description: 'Approve every prepared review for periods ending on or before this date (YYYY-MM-DD).' },
        attestation: { type: 'string', description: 'What the approver reviewed, in their words. Default: the standard attestation.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'close_bundle',
    description:
      "A closed period's reproducibility bundle: the close's ledger snapshot (books.ledger), the entity's terms as the open " +
      'fund engine reads them (terms.json), the statements the engine computed (statements.json), and manifest.json, which ' +
      "records each file's SHA-256, the engine version and the audit trail's chain head. Returns the bundle hash (the SHA-256 " +
      'of manifest.json, also recorded on the close and in its period.close audit event), the result of verifying the stored ' +
      'bundle, a download link for the ZIP, and the files inline when they are small. Anyone can check the ZIP without this app: ' +
      '`fund-engine verify --bundle <dir> --expect-sha256 <hash>`. Needs LP capital and GP economics access: the bundle holds ' +
      "every partner's capital and the carry.",
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        period_end: { type: 'string', description: 'The closed period ending on this date (YYYY-MM-DD). Default: the latest close.' },
        include_files: { type: 'boolean', description: 'Return the files inline even when they are large (default: only when small).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'entity_call_settings',
    description:
      "An entity's capital-call settings: the wire instructions printed on its call notices, and the LPA's call notice period " +
      '(days, and whether they are calendar or business days) that each drafted notice is checked against. Empty or null when not set.',
    scope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_entity_call_settings',
    description:
      "Set an entity's wire instructions for call notices and its LPA call notice period, as the Capital calls page does. Send " +
      'only what changes. Changing the notice period is admin only (a member can propose it from a chat); the wire instructions ' +
      'are not. Read them back to the person before saving: a wrong account number goes out on every notice.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        wire_instructions: { type: 'string', description: 'The full wire instructions as the notices print them. Empty clears them.' },
        call_notice_days: { type: ['integer', 'null'], minimum: 0, maximum: 365, description: 'The LPA notice period in days; null clears it.' },
        call_notice_basis: { type: ['string', 'null'], enum: ['calendar', 'business', null], description: 'Whether the days are calendar or business days.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'entity_status',
    description:
      "An entity's status page: everything needing attention in its books, each issue with its level (blocker, warning, " +
      'info), what is wrong, what to do and a link to the page where it is fixed, plus where setup, the ledger, investments ' +
      'vs the tracker, the close and the bank stand. Use it to answer "what needs doing on this entity?" before a close or ' +
      'a quarter-end. The administrator-review issue is included only for a caller who can see LP capital, as in the app.',
    scope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

export const OPERATIONS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'verify_audit_trail',
    description:
      "Check that the books' audit trail has not been altered. Every event is hash-chained per fund (each row stores the " +
      "previous row's hash and its own), so this walks the chain in the database and again independently, and reports how many " +
      'events hold, the chain head (sequence and hash), and the first break if there is one: a row changed, removed or out of ' +
      'order. Pass a close bundle\'s pinned head (auditChain in its manifest) to also check the trail still reaches it, which ' +
      'catches rows cut off the end.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: {
        pinned_seq: { type: 'integer', description: "A pinned chain head's sequence number, e.g. from a close bundle manifest's auditChain.headSeq." },
        pinned_hash: { type: 'string', description: "That head's hash (auditChain.headHash). Send with pinned_seq." },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'close_status',
    description:
      'Where each entity stands for a quarter-end: whether the quarter is closed (closed, late, due, reopened, or none ' +
      'when the books do not reach it), whether the close review is prepared or approved and by whom, the review ' +
      'checks still open, when LP reporting is due from the entity profile (with days remaining), and where checking the ' +
      'outside administrator stands (administratorReview; reconciliation_status has the detail).',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: { quarter_end: QUARTER_END, vehicle: ENTITY_FILTER },
      additionalProperties: false,
    },
  },
  {
    name: 'reconciliation_status',
    description:
      "Where checking each vehicle's administrator stands for a quarter-end, across every vehicle you can see: whether the " +
      "administrator's figures are saved, whether the statement package was reviewed, how many errors and warnings are " +
      'still open, whether the review is signed off, and when LP reporting is due. A vehicle counts as having an ' +
      "administrator when its profile names one, it reports the administrator's figures, or it has been reviewed before. " +
      'Use it for "have we checked every administrator for Q3?"; statement_review_run and statement_review_findings work ' +
      'one vehicle. Writes nothing.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'lp_capital',
    accessFeature: 'lp_tracking',
    inputSchema: {
      type: 'object',
      properties: { quarter_end: QUARTER_END, vehicle: ENTITY_FILTER },
      additionalProperties: false,
    },
  },
  {
    name: 'data_request_status',
    description:
      "A quarter's portfolio data request: whether it was sent, when responses are due, and which active companies " +
      'have reported (yes), not yet (no), are not applicable (na) or were given up on (waived). Reporting is detected ' +
      'from KPI values recorded for the quarter, overridden by what the team marked.',
    scope: 'read',
    domain: 'portfolio',
    accessFeature: 'asks',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer' },
        quarter: { type: 'integer', minimum: 1, maximum: 4 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compliance_calendar',
    description:
      "The year's regulatory and reporting filings that apply to the fund (Form ADV, Form D, 13F, LP capital " +
      'statements, …), per entity, with their due dates and state: filed, open, overdue, or not_applicable for that ' +
      'occurrence. Items whose applicability nobody has decided yet are included and marked needs_review.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'compliance',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer', description: 'Default: this year.' },
        from: { type: 'string', description: 'Optional: only filings due on or after this date (YYYY-MM-DD).' },
        to: { type: 'string', description: 'Optional: only filings due on or before this date (YYYY-MM-DD).' },
        vehicle: ENTITY_FILTER,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lp_delivery_log',
    description:
      'What was emailed to LPs: notices, statements, letters, reports and documents, with the recipient, the subject, ' +
      'when, and whether the send failed. Newest first, from a date (default: 90 days ago).',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'lp_relations',
    accessFeature: 'lp_portal',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'YYYY-MM-DD. Default: 90 days ago.' },
        kind: { type: 'string', enum: ['notice', 'receipt', 'statement', 'letter', 'snapshot', 'document', 'announcement', 'reply'] },
        limit: { type: 'integer', description: 'Default 100, max 500.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'whats_due',
    description:
      'Everything the fund has open with a date on it, earliest first: compliance filings due within 30 days or ' +
      "overdue, this quarter's data request to send or chase, capital calls past due, and LP onboarding waiting on the " +
      'team. The same list as the ops reminder email, cut to what this user may see.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'compliance',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'firm_overview',
    description:
      'Every entity you can see with the state of its books, in one call (the firm landing): closed through, first and last ' +
      'entry, posted and draft entries, open bank rows, whether the trial balance ties, cash, investments at cost and value, ' +
      'and with backlog: true how many investment transactions are not yet in the ledger. Management companies only for a ' +
      'caller who holds that access. Use it for "which entities are behind?" before entity_status on one of them.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: {
        backlog: { type: 'boolean', description: 'Also count investment transactions not yet booked (slower). Default false.' },
        vehicle: ENTITY_FILTER,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'compliance_profile',
    description:
      "The fund's compliance profile: the answers on the compliance page's Fund Profile (SEC registration, regulatory AUM, " +
      'fund structure, fundraising, Reg D exemption, investor states, California nexus, public equity, CFTC activity, ' +
      'access persons, foreign entities and investors), and what they decide for each compliance item: applies, ' +
      'not_applicable or needs_review, with the reason. A question that is null has not been answered. Change it with ' +
      'set_compliance_profile.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'compliance',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_compliance_profile',
    description:
      "Change the fund's compliance profile, as the compliance page's Fund Profile form does. Send only the answers to " +
      'change; the rest keep their current value, and null clears one. Then, unless reevaluate is false, every compliance ' +
      "item's fund-level applicability is set again from the whole profile, as the form's Update & Re-evaluate does: an " +
      'item that applies is marked so, one that does not is dismissed with the reason, and the rest go back to ' +
      'undecided, which replaces any fund-level decision made by hand. Entity-level settings are not touched. ' +
      'For example registration_status era makes Form ADV and the IARD renewal apply; not_registered dismisses them.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'compliance',
    inputSchema: {
      type: 'object',
      properties: {
        registration_status: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.registration_status, null], description: 'How the firm is registered with the SEC: ria (SEC-registered investment adviser), era (exempt reporting adviser), not_registered (or the venture capital fund adviser exemption only), unsure.' },
        aum_range: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.aum_range, null], description: 'Regulatory AUM band, per the Form ADV instructions.' },
        fund_structure: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.fund_structure, null], description: 'lp, llc_partnership (LLC taxed as a partnership), llc_corp (LLC taxed as a corporation), other.' },
        fundraising_status: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.fundraising_status, null], description: 'actively_raising, closed_recent (closed in the last 12 months), closed_over_12m, evergreen.' },
        reg_d_exemption: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.reg_d_exemption, null], description: 'The Regulation D exemption the fund raised under: 506b, 506c, no, unsure.' },
        investor_state_count: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.investor_state_count, null], description: 'How many U.S. states the fund\'s investors live in.' },
        california_nexus: { type: ['array', 'null'], items: { type: 'string', enum: [...CA_NEXUS_OPTIONS] }, description: 'Every California tie that applies: hq_ca, investors_ca, investments_ca, fundraising_ca; or ["none"].' },
        public_equity: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.public_equity, null], description: 'yes_over_100m, yes_under_100m, yes_5pct_single (5%+ of one public company), no, unsure.' },
        cftc_activity: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.cftc_activity, null], description: 'Commodity interests: yes_with_exemption, yes_no_exemption, no, unsure.' },
        access_person_count: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.access_person_count, null], description: 'Access persons under the code of ethics.' },
        has_foreign_entities: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.has_foreign_entities, null], description: 'Any fund entity formed under foreign law and registered to do business in the U.S.' },
        has_foreign_investors: { type: ['string', 'null'], enum: [...PROFILE_OPTIONS.has_foreign_investors, null], description: 'Any non-U.S. investors or foreign financial accounts.' },
        reevaluate: { type: 'boolean', description: 'Default true: set every item\'s fund-level applicability again from the profile. false saves the answers only.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'firm_bank',
    description:
      'Every open bank row (not yet booked or still a draft) across the entities you can see, in one call (the firm-wide ' +
      'bank landing): per entity the count, money in and out, the oldest open row and when a feed was last imported; and ' +
      'the rows themselves (date, amount, description, counterparty, suggested account). Book them per entity with ' +
      'list_bank_transactions and post_bank_transaction. At most 1,000 rows; truncated says when there are more.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: { vehicle: ENTITY_FILTER },
      additionalProperties: false,
    },
  },
  {
    name: 'entity_family',
    description:
      'An entity group (a family: a fund, its GP and its management company, say) and the intercompany balances between its ' +
      'members, from both sides\' books, with any difference between them. Without group, lists the groups you can see and ' +
      'their members. Only members you can see are included, and management companies only with that access.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: { group: { type: 'string', description: "The group's name or id. Omit to list the groups." } },
      additionalProperties: false,
    },
  },
  {
    name: 'firm_drafts',
    description:
      'Every draft journal entry waiting to be posted, across all the entities you can see, in one call: the count per ' +
      'entity and each draft (entity, date, memo, source, size, number of lines, and any imbalance, which would stop it ' +
      'posting). Management companies are included only for a caller who holds that access. Post or discard them per ' +
      'entity with post_drafts or discard_drafts (vehicle and ids). At most 500 drafts are listed; truncated says when there are more.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'accounting',
    inputSchema: {
      type: 'object',
      properties: { vehicle: ENTITY_FILTER },
      additionalProperties: false,
    },
  },
]
