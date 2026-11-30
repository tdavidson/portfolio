// Pure metadata for the TAX tools: the tax-year lock, K-1 packages and what feeds them. NO server
// imports (the Settings key UI lists these). Handlers live in tax-tools.ts; the reads they share
// with the web routes live in lib/tax/k1-reads.ts.
//
// Each is gated as its route is (lib/access/route-domains.ts): the Tax page's routes are `tax`
// behind the tax_reporting switch, and realized gains is plain accounting. A K-1 holds the GP's
// carried interest, so the K-1 tools also need GP economics read, as the K-1 routes check in their
// handlers (lib/tax/access.ts).
//
//   tax_year_status     → api/accounting/tax-year (GET)
//   close_tax_year      → api/accounting/tax-year (POST action=close)
//   reopen_tax_year     → api/accounting/tax-year (POST action=reopen); admin-only
//   k_one_packages      → api/accounting/k1-packages (GET)
//   generate_k_one_package → api/accounting/k1-packages (POST action=generate)
//   finalize_k_one_package → api/accounting/k1-packages (POST action=finalize); admin-only
//   amend_k_one_package    → api/accounting/k1-packages (POST action=amend); admin-only
//   k_one_delivery_plan    → api/accounting/k1-deliveries (GET)
//   state_tax_worklist  → api/accounting/state-worklist (GET)
//   tax_forms           → api/accounting/tax-forms (GET)
//   realized_gains      → api/accounting/realized-gains (GET)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const TAX_YEAR = { type: 'integer', description: 'The tax year, e.g. 2026.' }
const PACKAGE = {
  type: 'string',
  description: "A K-1 package id from k_one_packages. Leave it out to use this vehicle's latest package for taxYear.",
}

export const TAX_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'tax_year_status',
    description:
      "Where this vehicle's tax year stands, as the Tax page shows it: whether it is closed (and when, or why it was " +
      "reopened), the year's K-1 packages, the fund holdings that still owe this vehicle a K-1, upstream K-1s amended " +
      'after they arrived, and every close and reopen. Writes nothing.',
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', required: ['taxYear'], properties: { taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'close_tax_year',
    description:
      "Close this vehicle's tax year, the tax book's own lock (the Tax page's Close year). Refused, with the reasons, while " +
      'something it needs is still open; read tax_year_status first. From a chat it waits for approval.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', required: ['taxYear'], properties: { taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'reopen_tax_year',
    description:
      'Reopen a closed tax year with a reason, so its tax book can change again. Says how many issued K-1 packages depend ' +
      'on the year; they stay as issued, and amend_k_one_package starts a corrected version. Admin only, as on the Tax page.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['taxYear', 'reason'],
      properties: { taxYear: TAX_YEAR, reason: { type: 'string', description: 'Why it is being reopened; kept with the year.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'k_one_packages',
    description:
      "This vehicle's K-1 packages: each year and version, its status (draft or final), when it was finalized, and its " +
      'warnings, with the blockers that stop it being finalized. Pass packageId (or taxYear) for one package with every ' +
      "partner's K-1 lines. K-1s include the GP's carried interest, so this needs GP economics access.",
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', properties: { taxYear: TAX_YEAR, packageId: PACKAGE }, additionalProperties: false },
  },
  {
    name: 'generate_k_one_package',
    description:
      "Generate a draft K-1 package for this vehicle and tax year from its tax book (the Tax page's Generate). Returns the " +
      'version, how many partners it covers and its blockers. A draft can be regenerated; finalizing it is a separate, ' +
      'admin-only step (finalize_k_one_package). Needs GP economics access. From a chat it waits for approval.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', required: ['taxYear'], properties: { taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'finalize_k_one_package',
    description:
      'Issue (finalize) a draft K-1 package, so its K-1s can be furnished to the partners. Refused, listing them, while it ' +
      'has blockers. Admin only, as on the Tax page. Needs GP economics access.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', properties: { packageId: PACKAGE, taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'amend_k_one_package',
    description:
      'Start an amended K-1 package for a year whose package was already issued: a new version from the tax book as it now ' +
      'stands, to finalize in turn. Admin only, as on the Tax page. Needs GP economics access.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', required: ['taxYear'], properties: { taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'k_one_delivery_plan',
    description:
      "How a package's K-1s will be furnished: who gets them electronically (with consent), who is on paper and why, and " +
      'who already has theirs, with the consent disclosure. The paper list is the envelopes to post. Writes nothing.',
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', properties: { packageId: PACKAGE, taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'record_k_one_consent',
    description:
      "Record a partner's consent to electronic K-1 delivery, or its withdrawal, as the fund received it (a signed form, " +
      'an email reply). The disclosure they agreed to is stored verbatim; the default one unless you pass the text. Note or ' +
      'attach the evidence. From a chat it waits for approval.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['lp', 'status'],
      properties: {
        lp: { type: 'string', description: 'The partner (LP entity name or id).' },
        status: { type: 'string', enum: ['granted', 'withdrawn'] },
        consentedAt: { type: 'string', description: 'YYYY-MM-DD the partner consented, when not today.' },
        disclosureText: { type: 'string', description: 'The disclosure they agreed to, when not the default.' },
        formatDescription: { type: 'string', description: 'The format consented to. Default PDF.' },
        evidenceNote: { type: 'string', description: 'Where the consent is recorded, e.g. the form or email.' },
        evidenceDocumentId: { type: 'string', description: 'An LP document of this fund holding the evidence (lp_documents).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'deliver_k_one',
    description:
      "Record one partner's K-1 from an issued package as furnished: by portal or email (needs their e-delivery consent) " +
      'or on paper. k_one_delivery_plan says who is which. Admin only, as on the Tax page.',
    scope: 'write',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      required: ['lp', 'method'],
      properties: {
        lp: { type: 'string', description: 'The partner (LP entity name or id).' },
        method: { type: 'string', enum: ['portal', 'email', 'paper'] },
        packageId: PACKAGE,
        taxYear: TAX_YEAR,
        notes: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'state_tax_worklist',
    description:
      "Which states a K-1 package's partners are in and how much income was allocated to each, with partners whose state " +
      'is unknown. A worklist for whoever applies the state rules (composite returns, withholding), not an answer. Needs ' +
      'GP economics access, as the package does.',
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: { type: 'object', properties: { packageId: PACKAGE, taxYear: TAX_YEAR }, additionalProperties: false },
  },
  {
    name: 'tax_forms',
    description:
      "Every partner's tax form standing (W-9 for a US person, the W-8 series otherwise) as of a date: whether a valid form " +
      'is on file, expiring or missing, whether it blocks a K-1 run, and whether the legal name on the form matches the ' +
      'partner. Only partners in your entities. Writes nothing.',
    scope: 'read',
    accessDomain: 'tax',
    accessFeature: 'tax_reporting',
    inputSchema: {
      type: 'object',
      properties: { asOf: { type: 'string', description: 'YYYY-MM-DD. Default today.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'realized_gains',
    description:
      "Realized gains by lot for this vehicle over a year or a date range: each disposal, the lots it used under the fund's " +
      'lot method, proceeds and gain per lot, and short or long-term holding period. The Schedule D / Form 8949 input.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer', description: 'A calendar year. Or pass start and end.' },
        start: { type: 'string', description: 'YYYY-MM-DD' },
        end: { type: 'string', description: 'YYYY-MM-DD' },
      },
      additionalProperties: false,
    },
  },
]
