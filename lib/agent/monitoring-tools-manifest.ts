// Pure metadata for the PORTFOLIO MONITORING tools (docs/spec/portfolio-monitoring.md): company
// contacts and the completeness grid. NO server imports. Handlers live in monitoring-tools.ts.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const CONTACT = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    email: { type: 'string' },
    title: { type: 'string' },
    isPrimary: { type: 'boolean', description: 'The main contact. At most one per company.' },
    reportsMetrics: { type: 'boolean', description: 'Data requests and follow-ups go to this contact. Default true.' },
  },
  required: ['email'],
  additionalProperties: false,
}

export const MONITORING_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'company_contacts',
    description:
      "A portfolio company's contacts: name, email, title, whether each is the primary contact and whether they report metrics. " +
      'Data requests and follow-ups go to every contact who reports metrics, and mail from them is matched to the company.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { company: { type: 'string', description: 'Company id or name.' } },
      required: ['company'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_contacts_save',
    description:
      "Replace a company's contact list with the one given (read it first with company_contacts and send it back with your changes; " +
      'a contact left out is removed). Or pass `pasted`: rows of name, email, title from a spreadsheet, which are added to the list.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        company: { type: 'string', description: 'Company id or name.' },
        contacts: { type: 'array', items: CONTACT },
        pasted: { type: 'string', description: 'Tab- or comma-separated rows: name, email, title. A header row is skipped.' },
      },
      required: ['company'],
      additionalProperties: false,
    },
  },
  {
    name: 'metric_completeness',
    description:
      'Which metrics each portfolio company has sent for a quarter: one row per active company, each metric received (with the email it ' +
      'came from), waiting in Review, or missing, and how many reporting contacts the company has. Use it to see who to chase, then ' +
      'data_request_send or send_company_followups.',
    scope: 'read',
    domain: 'portfolio',
    accessFeature: 'asks',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer' },
        quarter: { type: 'integer', minimum: 1, maximum: 4, description: 'Default: the last quarter that has ended.' },
        only_missing: { type: 'boolean', description: 'List only companies with something missing.' },
      },
      additionalProperties: false,
    },
  },
]
