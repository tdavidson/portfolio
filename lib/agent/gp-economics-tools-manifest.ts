// Pure metadata for the GP ECONOMICS tools: a GP or associate entity's members (ownership and carry
// weights, carry accrued, paid and unpaid, carry payments), carry held in escrow, and the fees the GP
// earns from portfolio companies. NO server imports (the Settings key UI lists these). Handlers live
// in gp-economics-tools.ts and call what the web routes call.
//
// Each is gated as its route is (lib/access/route-domains.ts and lib/access/admin-only.ts):
//
//   gp_economics             → api/accounting/gp-economics (GET)
//   set_gp_member_weights    → api/accounting/gp-economics (PUT); admin-only
//   link_carry_payment       → api/accounting/gp-economics (PUT paymentId); admin-only
//   record_carry_payment     → api/accounting/gp-economics (POST); admin-only
//   delete_carry_payment     → api/accounting/gp-economics (DELETE); admin-only
//   carry_escrow             → api/accounting/carry-escrow (GET)
//   record_carry_escrow      → api/accounting/carry-escrow (POST)
//   delete_carry_escrow      → api/accounting/carry-escrow (DELETE)
//   portfolio_fees           → api/accounting/portfolio-fees (GET)
//   record_portfolio_fee     → api/accounting/portfolio-fees (POST)
//   delete_portfolio_fee     → api/accounting/portfolio-fees (DELETE)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const GP = { accessDomain: 'gp_economics' as const }
const DATE = { type: 'string', description: 'YYYY-MM-DD' }
const MEMBER = { type: 'string', description: 'The member: a partner of this GP entity, by name or lp entity id (gp_economics lists them).' }

export const GP_ECONOMICS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'gp_economics',
    description:
      "This GP or associate entity's members, as the capital accounts page's GP panel shows them: each member's ownership " +
      'and carry weights (and the basis they come from), capital, carry accrued, paid and unpaid, and the carry payments ' +
      'recorded. Returns gp: null when this vehicle is not a GP or associate entity.',
    scope: 'read',
    ...GP,
    inputSchema: { type: 'object', properties: { asOf: DATE }, additionalProperties: false },
  },
  {
    name: 'set_gp_member_weights',
    description:
      "Set a GP member's ownership weight and/or carry weight (points). A field left out is kept; null clears it back to " +
      'the default basis. Admin only, as on the capital accounts page.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['member'],
      properties: {
        member: MEMBER,
        ownershipWeight: { type: ['number', 'null'], description: 'Zero or more; null clears it.' },
        carryWeight: { type: ['number', 'null'], description: 'Zero or more; null clears it.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'record_carry_payment',
    description:
      'Record carried interest paid to a GP member: the date, the amount and an optional memo, optionally linked to the ' +
      'posted carry distribution entry it came from (same date, recipient and amount). Admin only.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['member', 'paidDate', 'amount'],
      properties: {
        member: MEMBER,
        paidDate: DATE,
        amount: { type: 'number', description: 'Above zero.' },
        memo: { type: 'string' },
        journalEntryId: { type: 'string', description: 'A posted carry_distribution entry on this vehicle.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'link_carry_payment',
    description:
      'Link a recorded carry payment to the posted carry distribution entry it matches, or mark it as kept apart from the ' +
      'ledger (separate: true, no entry). Pass neither to unlink it. Admin only.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['paymentId'],
      properties: {
        paymentId: { type: 'string', description: 'From gp_economics (payments).' },
        journalEntryId: { type: 'string' },
        separate: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_carry_payment',
    description: 'Remove a recorded carry payment from this GP entity. Admin only.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['paymentId'],
      properties: { paymentId: { type: 'string', description: 'From gp_economics (payments).' } },
      additionalProperties: false,
    },
  },
  {
    name: 'carry_escrow',
    description: "Carried interest this vehicle holds in a third-party escrow: every deposit and release, oldest first, and the balance.",
    scope: 'read',
    ...GP,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'record_carry_escrow',
    description: 'Record a deposit into, or a release from, the carry escrow. From a chat it waits for approval.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['date', 'kind', 'amount'],
      properties: {
        date: DATE,
        kind: { type: 'string', enum: ['deposit', 'release'] },
        amount: { type: 'number', description: 'Above zero.' },
        memo: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_carry_escrow',
    description: 'Remove one carry escrow deposit or release. From a chat it waits for approval.',
    scope: 'write',
    ...GP,
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string', description: 'From carry_escrow.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'portfolio_fees',
    description:
      "Fees the GP earned from this vehicle's portfolio companies (advisory, transaction, directors' fees and so on), " +
      "oldest first. The fee schedule's offsets credit them against the management fee.",
    scope: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'record_portfolio_fee',
    description: 'Record a fee the GP earned from a portfolio company, so the fee schedule can offset it. From a chat it waits for approval.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['date', 'kind', 'amount'],
      properties: {
        date: DATE,
        kind: {
          type: 'string',
          enum: ['advisory', 'broken_deal', 'transaction', 'directors', 'monitoring', 'capital_markets', 'arrangement', 'origination', 'other', 'reimbursement'],
        },
        amount: { type: 'number', description: "This vehicle's share, above zero." },
        affiliatedAmount: { type: 'number', description: 'The part that belongs to affiliated positions, on top of amount.' },
        company: { type: 'string', description: 'The portfolio company (name or id).' },
        memo: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_portfolio_fee',
    description: 'Remove one portfolio-company fee. From a chat it waits for approval.',
    scope: 'write',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string', description: 'From portfolio_fees.' } },
      additionalProperties: false,
    },
  },
]
