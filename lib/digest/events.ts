// What a digest can hold. Each member picks, for their daily digest and for their weekly one, which
// of these go in (Settings → Digests, or set_digest_settings over MCP). Pure data, NO server imports:
// the Settings page lists these too.
//
// Each event names the access it needs. A member only sees an event they could open in the app, and
// even then each section is cut to the entities they can see (lib/digest/content.ts).

import type { Domain } from '@/lib/access/domains'
import type { FeatureKey } from '@/lib/types/features'

export type DigestPeriod = 'daily' | 'weekly'
export const DIGEST_PERIODS: DigestPeriod[] = ['daily', 'weekly']

export type DigestChannel = 'email' | 'slack'
export const DIGEST_CHANNELS: DigestChannel[] = ['email', 'slack']

export type DigestEventKey =
  | 'approvals'
  | 'company_updates'
  | 'kpi_moves'
  | 'unusual_values'
  | 'team_notes'
  | 'company_news'
  | 'close_status'
  | 'statement_review'
  | 'deadlines'

export interface DigestEvent {
  key: DigestEventKey
  label: string
  description: string
  /**
   * The access it needs: read in any one of `any`. null: every member (approvals: the queue is
   * already cut to what each person may see). `allEntities`: the source is fund-wide and cannot be
   * cut to some entities, so a member limited to some entities does not get it.
   */
  access: { any: Array<{ domain: Domain; feature?: FeatureKey }>; allEntities?: boolean } | null
  /** On by default when a member first turns this period on. */
  defaults: DigestPeriod[]
  /**
   * news: what happened in the period (nothing new, nothing shown).
   * status: where things stand now (shown whenever something is open, so it can repeat).
   */
  kind: 'news' | 'status'
}

export const DIGEST_EVENTS: DigestEvent[] = [
  {
    key: 'approvals',
    label: 'Changes waiting for approval',
    description: 'Staged changes waiting for a decision: an admin sees every one, a member the ones they staged. In Slack, each comes with Approve and Reject buttons when the fund allows it.',
    access: null,
    defaults: ['daily'],
    kind: 'status',
  },
  {
    key: 'company_updates',
    label: 'New company updates',
    description: 'Company updates received in the period, with their headline figures.',
    access: { any: [{ domain: 'portfolio' }] },
    defaults: ['daily', 'weekly'],
    kind: 'news',
  },
  {
    key: 'kpi_moves',
    label: 'Largest KPI moves',
    description: 'The biggest changes in figures recorded in the period, against each metric\'s previous period.',
    access: { any: [{ domain: 'portfolio' }] },
    defaults: ['weekly'],
    kind: 'news',
  },
  {
    key: 'unusual_values',
    label: 'Unusual values waiting in Review',
    description: 'Figures flagged as unusual that nobody has looked at yet.',
    access: { any: [{ domain: 'portfolio' }] },
    defaults: ['weekly'],
    kind: 'status',
  },
  {
    key: 'team_notes',
    label: 'Notes from the team',
    description: 'Notes teammates left in the period on what you can see.',
    access: { any: [{ domain: 'portfolio', feature: 'notes' }] },
    defaults: ['weekly'],
    kind: 'news',
  },
  {
    key: 'company_news',
    label: 'Company news',
    description: 'News found about portfolio companies in the period (when the fund has company news on).',
    access: { any: [{ domain: 'portfolio' }] },
    defaults: ['weekly'],
    kind: 'news',
  },
  {
    key: 'close_status',
    label: 'Quarter close',
    description: 'Entities whose latest quarter is not closed yet, or closed with review checks still open.',
    access: { any: [{ domain: 'accounting', feature: 'accounting' }] },
    defaults: ['weekly'],
    kind: 'status',
  },
  {
    key: 'statement_review',
    label: 'Administrator statement review',
    description: 'Entities with an outside administrator whose quarter is not yet checked: figures missing, not reviewed, or findings still open.',
    access: { any: [{ domain: 'lp_capital', feature: 'lp_tracking' }] },
    defaults: ['weekly'],
    kind: 'status',
  },
  {
    key: 'deadlines',
    label: 'Deadlines',
    description: 'Compliance filings, data requests, capital calls and other dated items that are overdue or coming up (the operational reminders list).',
    access: {
      any: [
        { domain: 'compliance' }, { domain: 'portfolio', feature: 'asks' }, { domain: 'lp_capital' },
        { domain: 'accounting' }, { domain: 'lp_relations', feature: 'lp_portal' },
      ],
      allEntities: true,
    },
    defaults: ['daily'],
    kind: 'status',
  },
]

export const DIGEST_EVENT_KEYS = DIGEST_EVENTS.map(e => e.key)

/** The five sections the original Monday digest had: what a member who had it keeps. */
export const LEGACY_WEEKLY_EVENTS: DigestEventKey[] = ['company_updates', 'kpi_moves', 'unusual_values', 'team_notes', 'company_news']

export function isDigestEventKey(v: unknown): v is DigestEventKey {
  return typeof v === 'string' && (DIGEST_EVENT_KEYS as string[]).includes(v)
}

export function defaultEvents(period: DigestPeriod): DigestEventKey[] {
  return DIGEST_EVENTS.filter(e => e.defaults.includes(period)).map(e => e.key)
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** How far back a digest looks. */
export function periodDays(period: DigestPeriod): number {
  return period === 'daily' ? 1 : 7
}
