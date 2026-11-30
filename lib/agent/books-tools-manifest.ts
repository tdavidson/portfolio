// Pure metadata for the BOOKS tools: vendors and the 1099 worksheet, and editing an existing
// account. NO server imports (the Settings key UI lists these). Handlers live in books-tools.ts and
// call what the web routes call. All are plain accounting, as their routes are
// (lib/access/route-domains.ts):
//
//   vendors          → api/accounting/vendors (GET)
//   save_vendor      → api/accounting/vendors (POST)
//   update_vendor    → api/accounting/vendors (PATCH)
//   vendor_payments  → api/accounting/vendor-payments (GET)
//   update_account   → api/accounting/chart (PATCH)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const VENDOR_FLAGS = {
  is1099Eligible: { type: 'boolean', description: 'Whether payments to this vendor are reportable on a 1099.' },
  tinOnFile: { type: 'boolean', description: "Whether the vendor's W-9 (TIN) is on file." },
  notes: { type: 'string' },
}

/** Fund-wide: the same vendor bills every entity of the firm. Fund-scoped dispatch, accounting grant. */
const FUND = { domain: 'portfolio' as const, accessDomain: 'accounting' as const }

export const BOOKS_FUND_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'vendors',
    description: "The fund's vendors (payees), each with whether it is 1099 eligible and whether its TIN is on file.",
    scope: 'read',
    ...FUND,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'save_vendor',
    description: 'Add a vendor, or find it by name when the fund already has it, and set its 1099 flags. From a chat it waits for approval.',
    scope: 'write',
    ...FUND,
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: { name: { type: 'string', description: 'Up to 120 characters.' }, ...VENDOR_FLAGS },
      additionalProperties: false,
    },
  },
  {
    name: 'update_vendor',
    description: "Rename a vendor or change its 1099 flags or notes. A field left out is kept. From a chat it waits for approval.",
    scope: 'write',
    ...FUND,
    inputSchema: {
      type: 'object',
      required: ['vendor'],
      properties: { vendor: { type: 'string', description: 'The vendor: name or id.' }, name: { type: 'string', description: 'A new name.' }, ...VENDOR_FLAGS },
      additionalProperties: false,
    },
  },
]

/** Per vehicle. */
export const BOOKS_LEDGER_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'vendor_payments',
    description:
      "The 1099 worksheet: cash this vehicle paid each vendor in a year, with each vendor's 1099 flags. Eligible vendors at " +
      'or above the threshold are reportable; those without a TIN on file are the ones to ask for a W-9.',
    scope: 'read',
    inputSchema: {
      type: 'object',
      required: ['year'],
      properties: { year: { type: 'integer', description: 'The calendar year, e.g. 2026.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'update_account',
    description:
      "Rename an account on this vehicle's chart, hide it (isActive: false) or show it again, or set the reporting category " +
      "its postings file under. A partner's capital account follows the partner and cannot be edited here. From a chat it " +
      'waits for approval.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['accountCode'],
      properties: {
        accountCode: { type: 'string', description: 'The account code, from list_accounts.' },
        name: { type: 'string' },
        isActive: { type: 'boolean' },
        reportingCategory: { type: ['string', 'null'], description: 'A reporting category for an income or expense account; null clears it.' },
      },
      additionalProperties: false,
    },
  },
]
