// Pure metadata for the ASKS tools: sending the quarterly data request to portfolio companies and the
// optional follow-up emails to the ones that haven't answered. The same actions as the Asks page.
// NO server imports. Handlers live in asks-tools.ts. data_request_status (operations) reads where
// the request stands.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const ASKS = { domain: 'portfolio' as const, accessFeature: 'asks' as const }

const PREVIEW_FIRST =
  'Call it first with preview: true, show the person the recipients and the email, and only after they explicitly say yes call it again without preview.'
const TEST_PARAM = { type: 'boolean', description: 'Send the email once to the person\'s own sign-in address instead. Nothing goes to any company and nothing is recorded.' }
const COMPANIES = {
  description: '"all" (default): every active company with a contact email (for follow-ups, every one still owed a response). Or a list of companies by id or name.',
  oneOf: [{ type: 'string', enum: ['all'] }, { type: 'array', items: { type: 'string' } }],
}

const SCHEDULE_FIELDS = {
  subject: { type: 'string', description: 'Up to 200 characters. Placeholders: {{company}}, {{period}}, {{dueDate}}, {{fund}}.' },
  body: { type: 'string', description: 'The email text, plain text. The same placeholders as the subject.' },
  daysBefore: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 60 }, description: 'Days before the responses-due date to send a reminder, e.g. [7, 2]. [] for none.' },
  onDueDate: { type: 'boolean', description: 'Send one on the due date.' },
  overdueEveryDays: { type: 'integer', minimum: 0, maximum: 60, description: 'Days between follow-ups once the due date has passed; 0 for none.' },
  maxOverdue: { type: 'integer', minimum: 0, maximum: 10, description: 'How many follow-ups after the due date, at most.' },
  cc: { type: 'string', description: 'Addresses to copy on every follow-up, comma-separated. "" for none.' },
  bcc: { type: 'string', description: 'Addresses to blind-copy on every follow-up. "" for none.' },
}

export const ASKS_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'data_request_send',
    description:
      "Email the quarterly information request to portfolio companies, from the fund's asks email provider (Gmail or Outlook " +
      'send it from the connected mailbox). One email per company, all of its contact addresses in To. Records the request with its ' +
      'quarter and responses-due date, which data_request_status and the follow-ups read. Admin only. ' + PREVIEW_FIRST +
      ' test: true sends it once to the person\'s own address.',
    scope: 'write',
    ...ASKS,
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string' },
        body: { type: 'string', description: 'The email text, plain text. Line breaks are kept.' },
        companies: COMPANIES,
        year: { type: 'integer', description: 'The year of the quarter the request asks about.' },
        quarter: { type: 'integer', minimum: 1, maximum: 4 },
        due_date: { type: 'string', description: 'When responses are due, YYYY-MM-DD. The follow-up schedule counts from it.' },
        cc: { type: 'string' },
        bcc: { type: 'string' },
        preview: { type: 'boolean', description: 'Return the recipients and the email, and send nothing.' },
        test: TEST_PARAM,
      },
      required: ['subject', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'company_followups',
    description:
      'The follow-up emails to portfolio companies that have not answered the latest data request: whether they are on, the ' +
      'subject, text and schedule, the request they follow up on (quarter and due date), and for each company whether it still ' +
      'owes a response, which follow-ups it was sent, and when the next one goes. Admin only.',
    scope: 'read',
    ...ASKS,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_company_followups',
    description:
      'Turn the automatic follow-ups on or off and change their subject, text, schedule and copies, or the latest request\'s ' +
      'responses-due date. Send only the fields to change. Off by default; once on, a daily run sends each company that still owes a ' +
      'response one email per schedule step. The same settings as the Asks page. Admin only.',
    scope: 'write',
    ...ASKS,
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        ...SCHEDULE_FIELDS,
        dueDate: { type: 'string', description: 'The latest data request\'s responses-due date, YYYY-MM-DD. "" clears it (follow-ups then wait).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'send_company_followups',
    description:
      'Send a follow-up now, outside the schedule, to chosen companies that still owe a response (or all of them), using the saved ' +
      'subject and text. Admin only. ' + PREVIEW_FIRST + ' test: true sends one copy to the person\'s own address.',
    scope: 'write',
    ...ASKS,
    inputSchema: {
      type: 'object',
      properties: {
        companies: COMPANIES,
        preview: { type: 'boolean', description: 'Return the emails, and send nothing.' },
        test: TEST_PARAM,
      },
      additionalProperties: false,
    },
  },
]
