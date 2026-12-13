// Sending the daily and weekly digests. Started by the daily tick (lib/cron/dispatch.ts) only when
// some member has a digest on. Each member's digest is built once and goes to every channel they
// picked: email through the fund's system email provider, Slack as a direct message from the fund's
// Slack app. A digest with nothing in it is not sent. last_sent_on makes a second run on the same
// day send nothing new.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getOutboundConfig, sendOutboundEmail } from '@/lib/email'
import { loadAccessContext } from '@/lib/access/effective'
import { getSlackConfig, slackDirectMessage, type SlackConfig } from '@/lib/slack/client'
import { ensureSlackLink } from '@/lib/slack/links'
import { isEmptyMemberDigest, loadMemberDigest, type MemberDigest } from './content'
import { digestEmailHtml, digestEmailSubject, digestSlackMessage } from './render'
import { dueOn, settingFromRow } from './settings'
import type { DigestPeriod } from './events'

export interface DigestsRunResult { sent: number; skipped: number; failed: number; emails: number; slackMessages: number }

export interface FundCache {
  fundName: string
  email: { config: any; from?: string } | null
  slack: SlackConfig | null
}

export function siteUrl(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || ''
  return raw.replace(/\/$/, '')
}

export async function loadFund(admin: SupabaseClient, fundId: string): Promise<FundCache> {
  const db = admin as any
  const [config, { data: fund }, { data: fs }, slack] = await Promise.all([
    getOutboundConfig(admin, fundId, 'system').catch(() => null),
    db.from('funds').select('name').eq('id', fundId).maybeSingle(),
    db.from('fund_settings').select('system_email_from_name, system_email_from_address').eq('fund_id', fundId).maybeSingle(),
    getSlackConfig(admin, fundId),
  ])
  const fundName = fs?.system_email_from_name || fund?.name || 'Portfolio'
  return {
    fundName,
    email: config ? { config, from: fs?.system_email_from_address ? `${fundName} <${fs.system_email_from_address}>` : undefined } : null,
    slack,
  }
}

/** Send one member's digest to the channels they picked. Returns how many went out. */
export async function deliverDigest(
  admin: SupabaseClient,
  member: { fundId: string; userId: string },
  digest: MemberDigest,
  channels: readonly string[],
  fund: FundCache,
): Promise<{ emails: number; slackMessages: number; problems: string[] }> {
  const out = { emails: 0, slackMessages: 0, problems: [] as string[] }
  const meta = { fundName: fund.fundName, siteUrl: siteUrl() }
  let email: string | null = null
  const userEmail = async () => {
    if (email) return email
    const { data: { user } } = await admin.auth.admin.getUserById(member.userId)
    email = user?.email ?? null
    return email
  }

  if (channels.includes('email')) {
    const to = await userEmail()
    if (!fund.email) out.problems.push('The fund has no outbound email provider set up.')
    else if (!to) out.problems.push('No email address on the account.')
    else {
      await sendOutboundEmail(fund.email.config, {
        to, from: fund.email.from, subject: digestEmailSubject(fund.fundName, digest), html: digestEmailHtml(digest, meta),
      })
      out.emails++
    }
  }

  if (channels.includes('slack')) {
    if (!fund.slack) out.problems.push('The fund has no Slack app set up.')
    else {
      const link = await ensureSlackLink(admin, member.fundId, member.userId, fund.slack, userEmail)
      if (!link) out.problems.push('No Slack user with this account\'s email was found in the fund\'s Slack workspace.')
      else {
        const message = digestSlackMessage(digest, meta, {
          // Buttons only where a press can be verified and the fund has opened that door.
          approvalButtons: fund.slack.approvalsEnabled && !!fund.slack.signingSecret,
        })
        await slackDirectMessage(fund.slack.botToken, link.slackUserId, message)
        out.slackMessages++
      }
    }
  }
  return out
}

/** Every member's digest that is due today and not yet sent. */
export async function sendDigests(admin: SupabaseClient, opts: { now?: Date; deadline?: number } = {}): Promise<DigestsRunResult> {
  const db = admin as any
  const now = opts.now ?? new Date()
  const today = now.toISOString().slice(0, 10)
  const out: DigestsRunResult = { sent: 0, skipped: 0, failed: 0, emails: 0, slackMessages: 0 }
  const { data: rows, error } = await db.from('member_digests')
    .select('fund_id, user_id, period, enabled, events, channels, weekday, last_sent_on').eq('enabled', true)
  if (error) throw new Error(`member_digests read failed: ${error.message}`)
  const funds = new Map<string, FundCache>()

  for (const row of (rows as any[]) ?? []) {
    if (opts.deadline && Date.now() > opts.deadline) break
    const setting = settingFromRow(row.period as DigestPeriod, row)
    if (!dueOn(setting, now)) { out.skipped++; continue }
    const markSent = () => db.from('member_digests').update({ last_sent_on: today })
      .eq('fund_id', row.fund_id).eq('user_id', row.user_id).eq('period', row.period)
    try {
      const { data: m } = await db.from('fund_members').select('role').eq('fund_id', row.fund_id).eq('user_id', row.user_id).maybeSingle()
      if (!m) { out.skipped++; continue }
      if (!funds.has(row.fund_id)) funds.set(row.fund_id, await loadFund(admin, row.fund_id))
      const fund = funds.get(row.fund_id)!
      const member = { fundId: row.fund_id, userId: row.user_id, role: m.role }
      const access = await loadAccessContext(admin, member.fundId, member.userId, member.role)
      const digest = await loadMemberDigest(admin, member, { period: setting.period, events: setting.events, now, access })
      if (isEmptyMemberDigest(digest)) { await markSent(); out.skipped++; continue }
      const r = await deliverDigest(admin, member, digest, setting.channels, fund)
      for (const p of r.problems) console.warn(`[digests] ${row.period} digest for a member of fund ${row.fund_id}: ${p}`)
      out.emails += r.emails
      out.slackMessages += r.slackMessages
      // Marked even when no channel could deliver, so a misconfigured channel is not retried all day.
      await markSent()
      if (r.emails + r.slackMessages > 0) out.sent++
      else out.skipped++
    } catch (e) {
      console.error('[digests]', e instanceof Error ? e.message : e)
      out.failed++
    }
  }
  return out
}
