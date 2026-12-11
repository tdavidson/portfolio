// Pure metadata for the LETTER RECONCILIATION tools. NO server imports.
// Handlers live in letter-reconciliation-tools.ts; the mechanics in lib/letter-reconciliation.
//
// The checks behind a quarterly LP letter, run on ONE vehicle, so they bind as ledger tools: the
// dispatcher resolves the vehicle with the caller's access and injects it. A run reads the books,
// the portfolio and the documents and changes none of them, so it is read level in lp_capital, like
// statement review; it keeps a record of the run and, when it passes, freezes the quarter's figures.
//
//   letter_reconciliation           → run the eight checks for a quarter end, keep the run, freeze the figures once they pass
//   letter_reconciliation_result    → the vehicle's latest run for a quarter end, without running again
//   explain_reconciliation_break    → a person's reason for one open break (lp_capital write; staged from chat)
//   letter_figure_set               → the frozen figures a letter is written from, with its hash and whether it is stale
//   letter_check_settings           → advisory or required, and the tolerance
//   letter_check_settings_save      → change them (lp_capital write)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const QUARTER_END = { type: 'string', description: 'The quarter end the letter reports, YYYY-MM-DD (03-31, 06-30, 09-30 or 12-31).' }
const read = { scope: 'read' as const, accessDomain: 'lp_capital' as const, accessFeature: 'lp_letters' as const }
const write = { scope: 'write' as const, accessDomain: 'lp_capital' as const, accessFeature: 'lp_letters' as const }

const OUTSIDE_LEDGER = {
  type: 'object',
  required: ['source'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', enum: ['quickbooks', 'carta'], description: 'Which outside ledger, as the vehicle maps it for import_journal.' },
    trial_balance: {
      type: 'object',
      description: 'Its trial balance at the quarter end: rows, or the report export as text.',
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object', required: ['account'],
            properties: { account: { type: 'string' }, debit: { type: 'number' }, credit: { type: 'number' }, balance: { type: 'number', description: 'Signed, debit positive; instead of debit and credit.' } },
          },
        },
        text: { type: 'string' },
      },
    },
    journal: {
      type: 'object',
      description: 'Its journal from the quarter start to today: transactions as import_journal takes them, or the report export as text. Used to find transactions the books never imported.',
      properties: { transactions: { type: 'array', items: { type: 'object' } }, text: { type: 'string' } },
    },
    read_with: { type: 'string', description: 'Where you read it: the connector, the report and its dates. Kept with the run.' },
  },
}

const ADMINISTRATOR = {
  type: 'object',
  required: ['source', 'as_of'],
  additionalProperties: false,
  description:
    "The fund administrator's figures at the quarter end, read from its connector (for Carta: the fund admin tables). " +
    "Leave out for a vehicle with no administrator, and for one whose administrator the app pulls itself (Carta, when the " +
    "vehicle reports Carta's figures and you are connected): the run then reads cash and investments from it. as_of must be the quarter end.",
  properties: {
    source: { type: 'string', description: 'Who and how, e.g. "Carta fund admin, balance sheet as of 2026-09-30". Kept with the run.' },
    as_of: { type: 'string' },
    cash: { type: 'number' },
    nav: { type: 'number' },
    investments_cost: { type: 'number' },
    investments_value: { type: 'number' },
    holdings: {
      type: 'array',
      items: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, cost: { type: 'number' }, fair_value: { type: 'number' } } },
    },
  },
}

export const LETTER_RECONCILIATION_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'letter_reconciliation',
    description:
      "Reconcile a vehicle's figures for a quarterly LP letter before it is drafted. Eight checks: the outside ledger " +
      "(QuickBooks or Carta GL) to the books, the outside ledger's completeness, each cash event three ways (notice, " +
      'transaction, journal entry), marks to their documents (fund interests against their statements), the portfolio to the ' +
      'books, token pricing, the roll-forward from the last final letter, and the administrator. Each comes back tied, open, ' +
      "explained or not applicable, with both sides and their sources. Pass the outside ledger's trial balance and journal, and " +
      "the administrator's figures, read from their connectors; a vehicle that keeps one and isn't given it is open. " +
      'The run is kept. Once nothing is open, the figures are frozen into a figure set the letter brief reads from. ' +
      'Run it again after fixing a break; explain a break that is right with explain_reconciliation_break.',
    ...read,
    inputSchema: {
      type: 'object', required: ['quarter_end'], additionalProperties: false,
      properties: {
        quarter_end: QUARTER_END,
        outside_ledgers: { type: 'array', items: OUTSIDE_LEDGER, description: 'One per outside ledger the vehicle keeps.' },
        administrator: ADMINISTRATOR,
        pull_administrator: { type: 'boolean', description: "Default true: with no administrator given, pull its cash and investments where the app can (Carta). false skips the pull." },
      },
    },
  },
  {
    name: 'letter_reconciliation_result',
    description:
      "The vehicle's latest letter reconciliation for a quarter end, without running it again: each check, the holdings' " +
      'valuation status (statement, prior statement or mark only), and whether the books changed since the run.',
    ...read,
    inputSchema: { type: 'object', required: ['quarter_end'], additionalProperties: false, properties: { quarter_end: QUARTER_END } },
  },
  {
    name: 'explain_reconciliation_break',
    description:
      "Record why one open break in the quarter's letter reconciliation is right (a timing difference, a known adjustment). " +
      "Take the break's key from letter_reconciliation. The note is kept with the difference it explains: while the " +
      'difference stays the same it carries to later runs; if the difference changes, the break opens again. Only what the ' +
      "person decided: never explain a break on your own judgement. Once nothing is open, the quarter's figures are frozen.",
    ...write,
    inputSchema: {
      type: 'object', required: ['quarter_end', 'check_key', 'note'], additionalProperties: false,
      properties: {
        quarter_end: QUARTER_END,
        check_key: { type: 'string', description: "The break's key, from letter_reconciliation." },
        note: { type: 'string', description: 'Why the difference is right, in the person\'s words.' },
      },
    },
  },
  {
    name: 'letter_figure_set',
    description:
      "The frozen figures behind the vehicle's letter for a quarter end: the vehicle's totals and each holding's cost, value " +
      'and valuation status, each with its date and source, the hash that identifies the set, and anything recorded after it ' +
      'was frozen that makes it stale. Pass figure_set_id for a particular set (a letter carries the one it was written from).',
    ...read,
    inputSchema: {
      type: 'object', required: ['quarter_end'], additionalProperties: false,
      properties: { quarter_end: QUARTER_END, figure_set_id: { type: 'string' } },
    },
  },
  {
    name: 'letter_check_settings',
    description:
      "The vehicle's letter-check setting: advisory (the default: problems are flagged on the draft, nothing is refused) or " +
      'required (a letter cannot be marked final while a break is open or its figures are stale), and the amount tolerance.',
    ...read,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'letter_check_settings_save',
    description:
      "Change the vehicle's letter-check setting. mode advisory or required; tolerance in currency units (default 1). " +
      'Only when the person asks.',
    ...write,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { mode: { type: 'string', enum: ['advisory', 'required'] }, tolerance: { type: 'number', minimum: 0 } },
    },
  },
]
