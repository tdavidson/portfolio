// Handlers for members' digests and the fund's Slack app (digest-tools-manifest.ts). They call the
// same services as Settings (lib/digest/member-service.ts, lib/slack/settings.ts).

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import {
  digestOverview, linkMemberSlack, previewMemberDigest, sendMemberDigestNow, unlinkMemberSlack, updateMemberDigest,
  type DigestMemberRef,
} from '@/lib/digest/member-service'
import { DigestSettingsError, isDigestPeriod } from '@/lib/digest/settings'
import { LEGACY_WEEKLY_EVENTS, type DigestPeriod } from '@/lib/digest/events'
import { saveSlackSettings, slackStatus, SlackSettingsError } from '@/lib/slack/settings'
import { siteOrigin } from '@/lib/site-links'

async function member(ctx: AgentToolContext): Promise<DigestMemberRef> {
  if (!ctx.userId) throw new Error('Digests are per person; this credential has no user.')
  const { data } = await (ctx.admin as any).from('fund_members').select('role').eq('fund_id', ctx.fundId).eq('user_id', ctx.userId).maybeSingle()
  if (!data) throw new Error('This credential is not a member of the fund.')
  return { fundId: ctx.fundId, userId: ctx.userId, role: data.role }
}

function period(input: any, fallback?: DigestPeriod): DigestPeriod {
  const p = input?.period ?? fallback
  if (!isDigestPeriod(p)) throw new Error('period must be daily or weekly.')
  return p
}

/** Service errors are the person's to fix; say them as they are. */
async function friendly<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof DigestSettingsError || e instanceof SlackSettingsError) throw new Error(e.message)
    throw e
  }
}

async function requireAdmin(ctx: AgentToolContext): Promise<DigestMemberRef> {
  const m = await member(ctx)
  if (m.role !== 'admin') throw new Error('Only an admin can see or change the fund\'s Slack app.')
  return m
}

export const DIGEST_HANDLERS: Record<string, AgentToolHandler> = {
  digest: async (ctx, input: any) => {
    const m = await member(ctx)
    const since = typeof input?.since === 'string' && input.since.trim() ? input.since.trim() : undefined
    if (since && (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)))) throw new Error('since must be an ISO date (YYYY-MM-DD).')
    return friendly(() => previewMemberDigest(ctx.admin, m, {
      period: period(input, 'daily'),
      events: Array.isArray(input?.events) ? input.events : undefined,
      since: since ? `${since}T00:00:00.000Z` : undefined,
    }, ctx.access))
  },

  digest_settings: async ctx => {
    const m = await member(ctx)
    return digestOverview(ctx.admin, m, ctx.access)
  },

  set_digest_settings: async (ctx, input: any) => {
    const m = await member(ctx)
    const p = period(input)
    const setting = await friendly(() => updateMemberDigest(ctx.admin, m, p, {
      enabled: input?.enabled, events: input?.events, channels: input?.channels, weekday: input?.weekday,
    }, ctx.access))
    return {
      setting,
      note: setting.enabled
        ? `The ${p} digest goes out ${p === 'daily' ? 'once a day' : 'once a week'} from the daily run when there is something in it.`
        : `No more ${p} digests. digest still answers on request.`,
    }
  },

  send_digest_now: async (ctx, input: any) => {
    const m = await member(ctx)
    return friendly(() => sendMemberDigestNow(ctx.admin, m, period(input)))
  },

  link_slack: async (ctx, input: any) => {
    const m = await member(ctx)
    if (input?.unlink === true) {
      await unlinkMemberSlack(ctx.admin, m)
      return { linked: false }
    }
    return friendly(() => linkMemberSlack(ctx.admin, m))
  },

  slack_settings: async ctx => {
    await requireAdmin(ctx)
    return slackStatus(ctx.admin, ctx.fundId, ctx.origin ?? siteOrigin())
  },

  set_slack_settings: async (ctx, input: any) => {
    await requireAdmin(ctx)
    if (input?.approvals_enabled === undefined && input?.refresh !== true) throw new Error('Send approvals_enabled and/or refresh: true.')
    await friendly(() => saveSlackSettings(ctx.admin, ctx.fundId, { approvalsEnabled: input?.approvals_enabled, refresh: input?.refresh }))
    return slackStatus(ctx.admin, ctx.fundId, ctx.origin ?? siteOrigin())
  },

  // Older names, kept so existing chats and scripts still work.
  weekly_digest: async ctx => {
    const m = await member(ctx)
    const [overview, thisWeek] = await Promise.all([
      digestOverview(ctx.admin, m, ctx.access),
      previewMemberDigest(ctx.admin, m, { period: 'weekly' }, ctx.access),
    ])
    return { subscribed: overview.weekly.enabled, lastSentOn: overview.weekly.lastSentOn, setting: overview.weekly, thisWeek, empty: thisWeek.empty }
  },

  set_weekly_digest: async (ctx, input: any) => {
    if (typeof input?.enabled !== 'boolean') throw new Error('enabled must be true or false.')
    const m = await member(ctx)
    const overview = await digestOverview(ctx.admin, m, ctx.access)
    const allowed = new Set(overview.events.map(e => e.key))
    const patch: Record<string, unknown> = { enabled: input.enabled }
    // Turning it on for the first time: the sections the weekly digest always had, by email.
    if (input.enabled && overview.weekly.events.length === 0) patch.events = LEGACY_WEEKLY_EVENTS.filter(k => allowed.has(k))
    if (input.enabled && overview.weekly.channels.length === 0) patch.channels = ['email']
    await friendly(() => updateMemberDigest(ctx.admin, m, 'weekly', patch, ctx.access))
    return { subscribed: input.enabled, note: input.enabled ? 'The weekly digest goes out when there is something new.' : 'No more weekly digests.' }
  },
}
