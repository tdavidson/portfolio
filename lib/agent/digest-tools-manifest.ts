// Pure metadata for members' daily and weekly digests (lib/digest) and the fund's Slack app
// (lib/slack). NO server imports. Handlers live in digest-tools.ts.
//
// A member's digests are their own preference, so set_digest_settings, link_slack and
// send_digest_now (which sends only to the member themselves) apply directly (lib/agent/dispatch.ts
// DRAFT_ONLY). set_slack_settings is the fund's Slack app: admin only, staged from chat.

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { DIGEST_EVENTS } from '@/lib/digest/events'

const PERIOD = { type: 'string', enum: ['daily', 'weekly'], description: 'daily (the last day) or weekly (the last seven days).' }
const EVENTS = {
  type: 'array',
  items: { type: 'string', enum: DIGEST_EVENTS.map(e => e.key) },
  description: 'Event keys: ' + DIGEST_EVENTS.map(e => `${e.key} (${e.label.toLowerCase()})`).join(', ') + '. digest_settings lists the ones this person may pick.',
}

export const DIGEST_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'digest',
    description:
      'The digest for the person asking, now: what happened in the last day (daily) or week (weekly), and what is waiting, across what ' +
      'they can see. Covers the events they picked for that digest in Settings (or the `events` given): changes waiting for their ' +
      'approval, new company updates, largest KPI moves, unusual values in Review, team notes, company news, the quarter close, ' +
      'administrator statement review and deadlines. Use for "what did I miss", "anything for me today", "my weekly digest". ' +
      '`since` (YYYY-MM-DD) looks back to that date instead. Writes and sends nothing.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: {
        period: PERIOD,
        events: EVENTS,
        since: { type: 'string', description: 'Optional ISO date (YYYY-MM-DD) to look back to instead of one day or week.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'digest_settings',
    description:
      'The person\'s own daily and weekly digests: whether each is on, which events it covers, whether it comes by email and/or Slack, ' +
      'the weekday of the weekly one, when each was last sent, the events they may choose from, and whether the fund has a Slack app ' +
      'and their Slack account is linked.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_digest_settings',
    description:
      'Change the person\'s own daily or weekly digest: turn it on or off, pick its events, choose email and/or slack, and for the weekly ' +
      'one the weekday (0 Sunday to 6 Saturday, UTC; default Monday). Only what is sent applies; the rest stays. Digests go out once a ' +
      'day from the daily run, and only when there is something in them. Slack needs the fund\'s Slack app (an admin sets it up) and ' +
      'links the person by their account email the first time it sends.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      required: ['period'],
      properties: {
        period: PERIOD,
        enabled: { type: 'boolean' },
        events: EVENTS,
        channels: { type: 'array', items: { type: 'string', enum: ['email', 'slack'] }, description: 'Where it goes: email, slack or both.' },
        weekday: { type: 'integer', minimum: 0, maximum: 6, description: 'Weekly only: 0 Sunday … 6 Saturday (UTC).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'send_digest_now',
    description:
      'Send the person their daily or weekly digest now, to the channels it is set to, to see what it looks like. Goes only to the ' +
      'person themselves and does not count as that day\'s. Nothing is sent when there is nothing in it.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      required: ['period'],
      properties: { period: PERIOD },
      additionalProperties: false,
    },
  },
  {
    name: 'link_slack',
    description:
      'Link the person to their Slack account in the fund\'s Slack workspace, found by the email on their account (it must be the same ' +
      'in Slack), so their digests can come as Slack direct messages. unlink: true removes the link.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { unlink: { type: 'boolean' } },
      additionalProperties: false,
    },
  },
  {
    name: 'slack_settings',
    description:
      'The fund\'s Slack app: whether one is set up (saved in Settings or from the environment), its workspace, whether the signing ' +
      'secret is there, whether approving from Slack is on, how many members are linked, and the Interactivity URL to paste in the ' +
      'Slack app. Admin only.',
    scope: 'read',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_slack_settings',
    description:
      'Turn approving from Slack on or off for the fund (approvals_enabled), or ask Slack again which workspace the app is in (refresh). ' +
      'With approvals on, changes waiting for a person in a Slack digest carry Approve and Reject buttons, decided under the same rules ' +
      'as the Approvals page; publishing to LPs is still approved only in the app. The bot token and signing secret are refused here: ' +
      'they go in Settings → Slack or SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET. Admin only.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    inputSchema: {
      type: 'object',
      properties: {
        approvals_enabled: { type: 'boolean' },
        refresh: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'weekly_digest',
    description:
      'Older name for digest_settings plus digest with period weekly: whether the person gets the weekly digest and what this week\'s ' +
      'would hold. Prefer digest and digest_settings.',
    scope: 'read',
    domain: 'portfolio',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'set_weekly_digest',
    description: 'Older name for set_digest_settings with period weekly: turn the person\'s weekly digest on or off. Prefer set_digest_settings.',
    scope: 'write',
    domain: 'portfolio',
    inputSchema: {
      type: 'object',
      properties: { enabled: { type: 'boolean' } },
      required: ['enabled'],
      additionalProperties: false,
    },
  },
]
