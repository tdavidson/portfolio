// Pure metadata for the quarterly VALUATION tools (lib/portfolio/valuations.ts): each holding's
// choice for a quarter (held at the last round or valued), the portfolio-company-valuation skill and
// the brief it works from, saving the memo, workbook and proposal, and staging the mark for a person
// to approve. NO server imports; handlers live in valuation-tools.ts.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const COMPANY = { type: 'string', description: 'Company id, or the company name (matched case-insensitively).' }
const VEHICLE = { type: 'string', description: 'The entity that holds it (its name). Optional when the company sits in exactly one of your entities.' }
const QUARTER = { type: 'string', description: 'The quarter end, YYYY-03-31, YYYY-06-30, YYYY-09-30 or YYYY-12-31.' }

/** The staged mark's input, shared with its pending action (lib/pending-actions/valuation-mark.ts). */
export const APPLY_VALUATION_MARK_SCHEMA = {
  type: 'object',
  required: ['company', 'vehicle', 'period_end', 'valuation_id', 'proposed_value'],
  properties: {
    company: { type: 'string', description: 'Company id or name.' },
    vehicle: { type: 'string', description: 'The entity that holds it (its name).' },
    period_end: { type: 'string', description: 'The quarter end valued, YYYY-MM-DD.' },
    valuation_id: { type: 'string', description: 'The valuation save_valuation returned.' },
    proposed_value: { type: 'number', description: 'The value save_valuation saved, repeated so the approver approves exactly that value.' },
  },
  additionalProperties: false,
}
const base = { domain: 'portfolio' as const, accessDomain: 'portfolio' as const, accessFeature: 'investments' as const }

export const VALUATION_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'valuation_methods',
    description:
      'How each operating company still held is carried at a quarter end, entity by entity: held at the last round (the default) ' +
      'or valued that quarter with the portfolio-company-valuation skill, and for a valued one where it stands (to be valued, memo ' +
      'ready, mark waiting for approval, mark posted). The choice is made quarter by quarter; set it with set_valuation_method.',
    scope: 'read',
    ...base,
    inputSchema: {
      type: 'object',
      properties: {
        vehicle: { type: 'string', description: 'One entity (its name). Default: every entity you can see.' },
        period_end: { ...QUARTER, description: QUARTER.description + ' Default: the latest quarter end.' },
        valued_only: { type: 'boolean', description: 'Only the holdings set to be valued.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'set_valuation_method',
    description:
      'Choose how one holding is carried at one quarter end: "valued" (value it with the portfolio-company-valuation skill: comps, ' +
      'DCF and a calibration to the last round, plus a memo) or "last_round" (hold it at the last round price). Posts nothing. ' +
      'Refused while a valued mark for that quarter waits for approval or after it is posted.',
    scope: 'write',
    ...base,
    inputSchema: {
      type: 'object',
      required: ['company', 'period_end', 'method'],
      properties: { company: COMPANY, vehicle: VEHICLE, period_end: QUARTER, method: { type: 'string', enum: ['valued', 'last_round'] } },
      additionalProperties: false,
    },
  },
  {
    name: 'valuation_skill',
    description:
      'The portfolio-company-valuation skill, as this app holds it: SKILL.md (standing rules, inputs, workflow, review checklist) ' +
      'and its references (data request, methods, model layout, memo template), plus how it runs inside this app. Read it before ' +
      'valuing a holding; it is always the current version, so prefer it to a copy you hold.',
    scope: 'read',
    ...base,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'valuation_brief',
    description:
      'Everything the app holds for valuing one holding at one quarter end, and what is missing: the company profile, reported ' +
      'figures (the last twelve periods of each metric, with sources), documents on file (read them with read_company_document), ' +
      'the transactions with round terms, the carried value and cost, last quarter\'s value, method and memo, and a check of each ' +
      'input the skill needs (on hand, partial or missing) with `ask`, the message to send the person for the gaps.',
    scope: 'read',
    ...base,
    inputSchema: {
      type: 'object',
      required: ['company', 'period_end'],
      properties: { company: COMPANY, vehicle: VEHICLE, period_end: QUARTER },
      additionalProperties: false,
    },
  },
  {
    name: 'save_valuation',
    description:
      'Save a valuation prepared with the portfolio-company-valuation skill as the holding\'s valuation support for the quarter: ' +
      'the memo (markdown), the workbook (a spreadsheet, stored as a document on the holding: upload it with ' +
      'company_document_upload_url and pass storage_path, or pass content_base64), the proposed value of the fund\'s position with ' +
      'its range, the share price if one was derived, and the method weights. Posts nothing; the holding must be set to be valued. ' +
      'Then stage the mark with propose_valuation_mark.',
    scope: 'write',
    ...base,
    inputSchema: {
      type: 'object',
      required: ['company', 'period_end', 'proposed_value', 'range_low', 'range_high', 'memo'],
      properties: {
        company: COMPANY,
        vehicle: VEHICLE,
        period_end: QUARTER,
        proposed_value: { type: 'number', description: "The fund's total fair value for this holding in this entity, after the allocation through the preference stack." },
        range_low: { type: 'number' },
        range_high: { type: 'number' },
        proposed_share_price: { type: 'number', description: "The fund's value per share, when the allocation gives one." },
        method_weights: {
          type: 'object',
          description: 'The weight of each method in the reconciliation, as fractions adding up to 1.',
          properties: { calibration: { type: 'number' }, market: { type: 'number' }, dcf: { type: 'number' } },
          additionalProperties: false,
        },
        summary: { type: 'string', description: 'One sentence: the conclusion and what moved it.' },
        memo: { type: 'string', description: 'The valuation memo in markdown, to the skill\'s memo template.' },
        workbook: {
          type: 'object',
          required: ['filename'],
          properties: {
            filename: { type: 'string', description: 'e.g. "Acme valuation 2026-12-31.xlsx".' },
            storage_path: { type: 'string', description: 'From company_document_upload_url, after the upload.' },
            content_base64: { type: 'string', description: 'The file itself, base64, up to 20 MB.' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'propose_valuation_mark',
    description:
      'Stage the mark a saved valuation proposes, for a person to approve: the change from the carried value is posted as a mark ' +
      'dated the quarter end, with the memo behind it, only when they approve. Pass the valuation_id and proposed_value that ' +
      'save_valuation returned, so what is approved is exactly what was saved.',
    scope: 'write',
    ...base,
    stagesAs: 'apply_valuation_mark',
    inputSchema: APPLY_VALUATION_MARK_SCHEMA,
  },
]
