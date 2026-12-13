// A member's own digests, as the Settings page and the MCP tools see them. One service so the two
// doors answer the same and refuse the same (the MCP parity rule).

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAccessContext, type AccessContext } from '@/lib/access/effective'
import { getSlackConfig } from '@/lib/slack/client'
import { getSlackLink, linkSlackByEmail, unlinkSlack } from '@/lib/slack/links'
import { availableEvents, isEmptyMemberDigest, loadMemberDigest, type MemberDigest } from './content'
import { DIGEST_EVENTS, type DigestPeriod } from './events'
import { DigestSettingsError, loadDigestSettings, saveDigestSetting, type DigestSetting, type DigestSettingPatch } from './settings'
import { deliverDigest, loadFund } from './send'

export interface DigestMemberRef { fundId: string; userId: string; role: string }

export interface DigestOverview {
  daily: DigestSetting
  weekly: DigestSetting
  /** The events this member may put in a digest. */
  events: Array<{ key: string; label: string; description: string; kind: 'news' | 'status' }>
  slack: {
    /** The fund has a Slack app set up. */
    configured: boolean
    workspace: string | null
    /** Approve and Reject buttons are on for the fund. */
    approvalsEnabled: boolean
    linked: boolean
  }
  email: { configured: boolean }
}

async function accessOf(admin: SupabaseClient, m: DigestMemberRef, access?: AccessContext) {
  return access ?? loadAccessContext(admin, m.fundId, m.userId, m.role)
}

export async function digestOverview(admin: SupabaseClient, m: DigestMemberRef, access?: AccessContext): Promise<DigestOverview> {
  const a = await accessOf(admin, m, access)
  const [settings, slack, link, { data: fs }] = await Promise.all([
    loadDigestSettings(admin, m.fundId, m.userId),
    getSlackConfig(admin, m.fundId),
    getSlackLink(admin, m.fundId, m.userId),
    (admin as any).from('fund_settings').select('outbound_email_provider').eq('fund_id', m.fundId).maybeSingle(),
  ])
  const allowed = new Set<string>(availableEvents(a).map(e => e.key))
  const visibleSetting = (x: DigestSetting): DigestSetting => ({ ...x, events: x.events.filter(k => allowed.has(k)) })
  return {
    daily: visibleSetting(settings.daily),
    weekly: visibleSetting(settings.weekly),
    events: availableEvents(a).map(e => ({ key: e.key, label: e.label, description: e.description, kind: e.kind })),
    slack: {
      configured: !!slack,
      workspace: slack?.teamName ?? null,
      approvalsEnabled: !!slack?.approvalsEnabled && !!slack?.signingSecret,
      linked: !!link && (!slack?.teamId || link.slackTeamId === slack.teamId),
    },
    email: { configured: !!fs?.outbound_email_provider },
  }
}

/** Change one of the member's digests. Refuses events they may not see and channels not set up. */
export async function updateMemberDigest(
  admin: SupabaseClient,
  m: DigestMemberRef,
  period: DigestPeriod,
  patch: DigestSettingPatch,
  access?: AccessContext,
): Promise<DigestSetting> {
  const a = await accessOf(admin, m, access)
  const allowed = new Set<string>(availableEvents(a).map(e => e.key))
  if (patch.events === undefined) {
    // Keep what was chosen, less anything this member may no longer see (a fresh row starts from the defaults).
    const current = (await loadDigestSettings(admin, m.fundId, m.userId))[period]
    patch = { ...patch, events: current.events.filter(k => allowed.has(k)) }
  }
  if (Array.isArray(patch.events)) {
    const refused = patch.events.filter(e => typeof e === 'string' && DIGEST_EVENTS.some(d => d.key === e) && !allowed.has(e))
    if (refused.length) {
      throw new DigestSettingsError(`Your access does not include: ${refused.map(k => DIGEST_EVENTS.find(e => e.key === k)?.label ?? k).join(', ')}.`)
    }
  }
  if (Array.isArray(patch.channels) && patch.channels.includes('slack')) {
    if (!(await getSlackConfig(admin, m.fundId))) {
      throw new DigestSettingsError('The fund has no Slack app set up yet. An admin adds it in Settings → Slack.')
    }
  }
  return saveDigestSetting(admin, m.fundId, m.userId, period, patch)
}

/** Link the member to their Slack user, found by their account email. */
export async function linkMemberSlack(admin: SupabaseClient, m: DigestMemberRef): Promise<{ linked: true; slackName: string }> {
  const config = await getSlackConfig(admin, m.fundId)
  if (!config) throw new DigestSettingsError('The fund has no Slack app set up yet. An admin adds it in Settings → Slack.')
  const { data: { user } } = await admin.auth.admin.getUserById(m.userId)
  if (!user?.email) throw new DigestSettingsError('Your account has no email address to find you in Slack by.')
  const link = await linkSlackByEmail(admin, m.fundId, m.userId, config, user.email)
  if (!link) throw new DigestSettingsError(`Nobody in the ${config.teamName ?? 'fund\'s'} Slack workspace uses ${user.email}. Use the same email in Slack as here, then try again.`)
  return { linked: true, slackName: link.slackName }
}

export async function unlinkMemberSlack(admin: SupabaseClient, m: DigestMemberRef): Promise<void> {
  await unlinkSlack(admin, m.fundId, m.userId)
}

/** What the member's digest holds right now (MCP `digest`, and the Settings preview). */
export async function previewMemberDigest(
  admin: SupabaseClient,
  m: DigestMemberRef,
  opts: { period: DigestPeriod; events?: readonly string[]; since?: string },
  access?: AccessContext,
): Promise<MemberDigest & { empty: boolean }> {
  const a = await accessOf(admin, m, access)
  let events = opts.events
  if (!events || events.length === 0) {
    const settings = await loadDigestSettings(admin, m.fundId, m.userId)
    events = settings[opts.period].events.length ? settings[opts.period].events : availableEvents(a).map(e => e.key)
  }
  const digest = await loadMemberDigest(admin, m, { period: opts.period, events, since: opts.since, access: a })
  return { ...digest, empty: isEmptyMemberDigest(digest) }
}

/**
 * Send the member their digest now, to the channels they picked (or the ones named), without
 * counting as today's: "send me one to see what it looks like".
 */
export async function sendMemberDigestNow(
  admin: SupabaseClient,
  m: DigestMemberRef,
  period: DigestPeriod,
  channels?: readonly string[],
): Promise<{ sent: boolean; emails: number; slackMessages: number; problems: string[]; empty: boolean }> {
  const access = await loadAccessContext(admin, m.fundId, m.userId, m.role)
  const settings = await loadDigestSettings(admin, m.fundId, m.userId)
  const setting = settings[period]
  const use = channels?.length ? channels : setting.channels
  if (!use.length) throw new DigestSettingsError('Pick email or slack to send it to.')
  const digest = await loadMemberDigest(admin, m, { period, events: setting.events.length ? setting.events : availableEvents(access).map(e => e.key), access })
  if (isEmptyMemberDigest(digest)) return { sent: false, emails: 0, slackMessages: 0, problems: [], empty: true }
  const r = await deliverDigest(admin, m, digest, use, await loadFund(admin, m.fundId))
  return { sent: r.emails + r.slackMessages > 0, ...r, empty: false }
}
