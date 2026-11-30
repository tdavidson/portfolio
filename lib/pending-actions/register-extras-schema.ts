// Input schemas for a call's charges, a distribution's deductions and imported payments. Pure data:
// the tool manifests (no server imports) and the pending-action registry both use them.

export const CHARGE_SCHEMA = (label: string, what: string) => ({
  type: 'array',
  description: what,
  items: {
    type: 'object',
    required: ['lp', 'amount', 'accountCode'],
    properties: {
      lp: { type: 'string', description: 'LP entity id or name.' },
      amount: { type: 'number' },
      accountCode: { type: 'string', description: `The account the ${label} goes to, by code (list_accounts).` },
      description: { type: 'string' },
    },
  },
})

export const PAYMENT_SCHEMA = {
  type: 'array',
  description: 'Payments already made against the lines (an imported register), posted once the register is recorded. Each is capped at its partner\'s line.',
  items: {
    type: 'object',
    required: ['lp', 'amount'],
    properties: { lp: { type: 'string', description: 'LP entity id or name.' }, amount: { type: 'number' }, date: { type: 'string', description: 'YYYY-MM-DD. Default the register date.' } },
  },
}
