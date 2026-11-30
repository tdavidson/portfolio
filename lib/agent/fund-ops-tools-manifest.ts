// Pure metadata for the FUND OPERATIONS tools: the management company's screen and intercompany
// charges, deal-by-deal carry, and LP closings. NO server imports (the Settings key UI lists these).
// Handlers live in fund-ops-tools.ts and call what the web routes call. Each is gated as its route
// is (lib/access/route-domains.ts and lib/access/admin-only.ts):
//
//   manco_overview               → api/manco/overview (GET)
//   intercompany_charges         → api/manco/intercompany (GET)
//   record_intercompany_charge   → api/manco/intercompany (POST action=charge)
//   settle_intercompany_charge   → api/manco/intercompany (POST action=settle)
//   deal_carry                   → api/accounting/deal-carry (GET)
//   lp_closings                  → api/accounting/closings (GET)
//   add_lp_closing               → api/accounting/closings (POST); admin-only
//   update_lp_closing            → api/accounting/closings (PATCH)
//   delete_lp_closing            → api/accounting/closings (DELETE); admin-only

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const MANCO = { accessDomain: 'management_company' as const }
const CAPITAL = { accessDomain: 'lp_capital' as const }
const DATE = { type: 'string', description: 'YYYY-MM-DD' }
const NAME_THE_MANCO = ' Name the management company as vehicle.'

export const FUND_OPS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'manco_overview',
    description:
      "The management company's screen in one read: cash, the quarterly revenue and expense cycle, the expense breakdown, " +
      'intercompany balances and the charge register (each charge as receivable or payable from the manco\'s side). ' +
      'Default window: the trailing eight quarters to today.' + NAME_THE_MANCO,
    scope: 'read',
    ...MANCO,
    inputSchema: { type: 'object', properties: { start: DATE, end: DATE }, additionalProperties: false },
  },
  {
    name: 'intercompany_charges',
    description:
      "The management company's intercompany charge register and balances, and the funds and SPVs it can bill " +
      '(counterparties, with their vehicle ids).' + NAME_THE_MANCO,
    scope: 'read',
    ...MANCO,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'record_intercompany_charge',
    description:
      'Record an intercompany charge between the management company and a fund or SPV, and post BOTH sides. direction is ' +
      "from the manco's side: receivable when the manco bills the counterparty (a management fee), payable when the " +
      'counterparty bills the manco. From a chat it waits for approval.' + NAME_THE_MANCO,
    scope: 'write',
    ...MANCO,
    inputSchema: {
      type: 'object',
      required: ['kind', 'chargeDate', 'amount', 'counterparty', 'direction'],
      properties: {
        kind: { type: 'string', enum: ['management_fee', 'expense_reimbursement', 'allocated_cost', 'loan_advance', 'loan_repayment', 'other'] },
        chargeDate: DATE,
        amount: { type: 'number', description: 'Above zero.' },
        counterparty: { type: 'string', description: 'The fund or SPV: its name or vehicle id, from intercompany_charges.' },
        direction: { type: 'string', enum: ['receivable', 'payable'] },
        memo: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'settle_intercompany_charge',
    description: 'Settle an accrued intercompany charge on a date, posting the settlement on both sides. From a chat it waits for approval.' + NAME_THE_MANCO,
    scope: 'write',
    ...MANCO,
    inputSchema: {
      type: 'object',
      required: ['chargeId', 'settledDate'],
      properties: { chargeId: { type: 'string', description: 'From intercompany_charges.' }, settledDate: DATE },
      additionalProperties: false,
    },
  },
  {
    name: 'deal_carry',
    description:
      "Deal-by-deal (American) carry for this vehicle: each deal's cost, proceeds and remaining value, its share of fund " +
      "expenses, and the GP's carry entitlement on that deal's gain. A per-deal view; the whole-fund waterfall is run_waterfall.",
    scope: 'read',
    accessDomain: 'gp_economics',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lp_closings',
    description: "This vehicle's closings, oldest first, each with the partners admitted at it, and the partners admitted at none.",
    scope: 'read',
    ...CAPITAL,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'add_lp_closing',
    description: 'Add a closing to this vehicle (a name and a date). Admitting partners is update_lp_closing. Admin only, as on the Capital accounts page.',
    scope: 'write',
    ...CAPITAL,
    inputSchema: {
      type: 'object',
      required: ['name', 'closeDate'],
      properties: { name: { type: 'string', description: 'Up to 80 characters, e.g. First close.' }, closeDate: DATE, notes: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'update_lp_closing',
    description:
      'Rename or redate a closing, change its notes, or set who was admitted at it. members replaces the admitted set; a ' +
      'partner is admitted at one close per vehicle, so adding them here moves them from another. From a chat it waits for approval.',
    scope: 'write',
    ...CAPITAL,
    inputSchema: {
      type: 'object',
      required: ['closing'],
      properties: {
        closing: { type: 'string', description: 'The closing: its name or id, from lp_closings.' },
        name: { type: 'string' },
        closeDate: DATE,
        notes: { type: 'string' },
        members: { type: 'array', items: { type: 'string' }, description: 'Partners (LP entity names or ids) admitted at this close.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_lp_closing',
    description: 'Delete a closing and its admissions. Commitments are untouched. Admin only, as on the Capital accounts page.',
    scope: 'write',
    ...CAPITAL,
    inputSchema: {
      type: 'object',
      required: ['closing'],
      properties: { closing: { type: 'string', description: 'The closing: its name or id, from lp_closings.' } },
      additionalProperties: false,
    },
  },
]
