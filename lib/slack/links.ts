// Which Slack user each member is, in their fund's Slack workspace. Matched by the email on their
// Portfolio account, never typed in: a Slack button acts as the linked member, so the link must come
// from something Slack itself vouches for.

import type { SupabaseClient } from '@supabase/supabase-js'
import { slackUserByEmail, slackWhoAmI, type SlackConfig } from './client'

export interface SlackLink { slackTeamId: string; slackUserId: string; linkedAt: string }

export async function getSlackLink(admin: SupabaseClient, fundId: string, userId: string): Promise<SlackLink | null> {
  const { data, error } = await (admin as any).from('member_slack_links')
    .select('slack_team_id, slack_user_id, linked_at').eq('fund_id', fundId).eq('user_id', userId).maybeSingle()
  if (error || !data) return null
  return { slackTeamId: data.slack_team_id, slackUserId: data.slack_user_id, linkedAt: data.linked_at }
}

/** The fund's Slack team, learnt from the token and saved, so button presses can find the fund. */
export async function ensureTeamId(admin: SupabaseClient, fundId: string, config: SlackConfig): Promise<string> {
  if (config.teamId) return config.teamId
  const who = await slackWhoAmI(config.botToken)
  await (admin as any).from('fund_settings').update({ slack_team_id: who.teamId, slack_team_name: who.teamName }).eq('fund_id', fundId)
  config.teamId = who.teamId
  config.teamName = who.teamName
  return who.teamId
}

/**
 * Find the member in Slack by their account email and save the link. Returns null when the
 * workspace has no such user. Replaces an earlier link (a new workspace, a changed email).
 */
export async function linkSlackByEmail(
  admin: SupabaseClient,
  fundId: string,
  userId: string,
  config: SlackConfig,
  email: string,
): Promise<(SlackLink & { slackName: string }) | null> {
  const teamId = await ensureTeamId(admin, fundId, config)
  const user = await slackUserByEmail(config.botToken, email)
  if (!user) return null
  const db = admin as any
  // One Slack user is one member: a link someone else held to this Slack user goes.
  await db.from('member_slack_links').delete().eq('fund_id', fundId).eq('slack_team_id', teamId).eq('slack_user_id', user.id).neq('user_id', userId)
  const linkedAt = new Date().toISOString()
  const { error } = await db.from('member_slack_links').upsert(
    { fund_id: fundId, user_id: userId, slack_team_id: teamId, slack_user_id: user.id, linked_at: linkedAt },
    { onConflict: 'fund_id,user_id' },
  )
  if (error) throw new Error(`The Slack link could not be saved: ${error.message}`)
  return { slackTeamId: teamId, slackUserId: user.id, linkedAt, slackName: user.name }
}

export async function unlinkSlack(admin: SupabaseClient, fundId: string, userId: string): Promise<void> {
  await (admin as any).from('member_slack_links').delete().eq('fund_id', fundId).eq('user_id', userId)
}

/** The member's link in the fund's current workspace, made by email when there is none yet. */
export async function ensureSlackLink(
  admin: SupabaseClient,
  fundId: string,
  userId: string,
  config: SlackConfig,
  email: () => Promise<string | null>,
): Promise<SlackLink | null> {
  const teamId = await ensureTeamId(admin, fundId, config)
  const existing = await getSlackLink(admin, fundId, userId)
  if (existing && existing.slackTeamId === teamId) return existing
  const address = await email()
  if (!address) return null
  return linkSlackByEmail(admin, fundId, userId, config, address)
}

/** The member a Slack user is, in the fund whose workspace this is. */
export async function memberForSlackUser(
  admin: SupabaseClient,
  fundId: string,
  teamId: string,
  slackUserId: string,
): Promise<{ userId: string; role: string } | null> {
  const db = admin as any
  const { data: link } = await db.from('member_slack_links').select('user_id')
    .eq('fund_id', fundId).eq('slack_team_id', teamId).eq('slack_user_id', slackUserId).maybeSingle()
  if (!link) return null
  const { data: m } = await db.from('fund_members').select('role').eq('fund_id', fundId).eq('user_id', link.user_id).maybeSingle()
  return m ? { userId: link.user_id, role: m.role } : null
}
