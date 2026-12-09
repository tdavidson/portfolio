// Pure metadata for the MAILBOX READING tools (lib/mailbox). NO server imports (the Settings key UI
// lists these). Handlers live in mailbox-tools.ts and call lib/mailbox/service.ts, the same code as
// the /api/mailbox routes. Connecting a mailbox needs the provider's sign-in page, so it is done in
// Settings; everything else is here.
//
//   mailbox_status          → the fund switch, the caller's own connected mailboxes (admins: everyone's)
//   mailbox_check           → read the caller's own mailboxes now
//   mailbox_backfill        → read older mail, 1 to 24 months back
//   mailbox_disconnect      → disconnect the caller's own mailbox
//   set_mailbox_reading     → turn mailbox reading on or off for the fund (admins)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'

const BASE = { domain: 'portfolio' as const, accessFeature: 'inbound' as const }
const PROVIDER = { type: 'string', enum: ['gmail', 'outlook'], description: 'gmail (Google Workspace or Gmail) or outlook (Microsoft 365).' }

export const MAILBOX_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'mailbox_status',
    description:
      'Mailbox reading: whether the fund has it turned on (off by default), which sign-ins are set up, and the caller\'s own ' +
      'connected mailboxes with their state, last check, mail taken and any backfill. Admins also see who else connected. ' +
      'Mailbox reading picks up only mail exchanged with portfolio company contacts, company domains or authorized senders; ' +
      'everything else is never downloaded.',
    scope: 'read',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'mailbox_check',
    description: 'Read the caller\'s own connected mailboxes now and hand new portfolio mail to Inbound. Returns how many messages were looked at and taken.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'mailbox_backfill',
    description: 'Read older portfolio mail from the caller\'s own connected mailbox, 1 to 24 months back. Runs in the background over the next checks.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['provider', 'months'],
      properties: { provider: PROVIDER, months: { type: 'integer', minimum: 1, maximum: 24, description: 'How far back, in months.' } },
    },
  },
  {
    name: 'mailbox_disconnect',
    description: 'Disconnect the caller\'s own mailbox: stops reading it and revokes the sign-in. Mail already taken stays in Inbound.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, required: ['provider'], properties: { provider: PROVIDER } },
  },
  {
    name: 'set_mailbox_reading',
    description: 'Turn mailbox reading on or off for the whole fund (admins only). Off stops every connected mailbox being read; connections are kept.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, required: ['enabled'], properties: { enabled: { type: 'boolean' } } },
  },
]
