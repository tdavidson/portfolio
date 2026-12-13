// The fund's Slack app as an admin sets it up (Settings → Slack, and slack_settings /
// set_slack_settings over MCP). Keys are only ever taken from the Settings page or the environment,
// never through a chat, as with every other provider secret.

import { randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { envCredential } from '@/lib/credentials/env'
import { getSlackConfig, slackWhoAmI, SlackApiError } from './client'

export class SlackSettingsError extends Error {}

export interface SlackStatus {
  configured: boolean
  /** Where the bot token comes from. */
  source: 'settings' | 'environment' | null
  workspace: string | null
  teamId: string | null
  hasSigningSecret: boolean
  approvalsEnabled: boolean
  linkedMembers: number
  /** What to paste as the Slack app's Interactivity request URL. */
  interactivityUrl: string | null
}

export async function slackStatus(admin: SupabaseClient, fundId: string, origin?: string | null): Promise<SlackStatus> {
  const config = await getSlackConfig(admin, fundId)
  const { count } = await (admin as any).from('member_slack_links').select('id', { count: 'exact', head: true }).eq('fund_id', fundId)
  return {
    configured: !!config,
    source: config?.source ?? null,
    workspace: config?.teamName ?? null,
    teamId: config?.teamId ?? null,
    hasSigningSecret: !!config?.signingSecret,
    approvalsEnabled: !!config?.approvalsEnabled,
    linkedMembers: count ?? 0,
    interactivityUrl: origin ? `${origin.replace(/\/$/, '')}/api/slack/interactions` : null,
  }
}

async function fundDek(admin: SupabaseClient, fundId: string, updates: Record<string, unknown>): Promise<string> {
  const kek = process.env.ENCRYPTION_KEY
  if (!kek) throw new SlackSettingsError('Server misconfiguration: ENCRYPTION_KEY not set.')
  const { encrypt, decrypt } = await import('@/lib/crypto')
  const { data } = await (admin as any).from('fund_settings').select('encryption_key_encrypted').eq('fund_id', fundId).single()
  // Reuse the fund's one data key: a new one would leave every other saved secret undecryptable.
  if (data?.encryption_key_encrypted) return decrypt(data.encryption_key_encrypted, kek)
  const dek = randomBytes(32).toString('hex')
  updates.encryption_key_encrypted = encrypt(dek, kek)
  return dek
}

export interface SlackSettingsPatch {
  /** Settings page only. Empty string clears the saved token (the environment's is used, if any). */
  botToken?: unknown
  /** Settings page only. Empty string clears it. */
  signingSecret?: unknown
  approvalsEnabled?: unknown
  /** Ask Slack again which workspace the token belongs to. */
  refresh?: unknown
}

export async function saveSlackSettings(admin: SupabaseClient, fundId: string, patch: SlackSettingsPatch): Promise<void> {
  const updates: Record<string, unknown> = {}
  const { encrypt } = await import('@/lib/crypto')

  if (patch.botToken !== undefined) {
    if (typeof patch.botToken !== 'string') throw new SlackSettingsError('The bot token must be text.')
    const token = patch.botToken.trim()
    if (!token) {
      updates.slack_bot_token_encrypted = null
      updates.slack_team_id = null
      updates.slack_team_name = null
    } else {
      if (!token.startsWith('xoxb-')) throw new SlackSettingsError('That is not a bot token: it starts with xoxb-. Copy it from OAuth & Permissions in your Slack app.')
      let who
      try { who = await slackWhoAmI(token) } catch (e) {
        throw new SlackSettingsError(`Slack did not accept that token (${e instanceof SlackApiError ? e.code : 'no answer'}).`)
      }
      updates.slack_bot_token_encrypted = encrypt(token, await fundDek(admin, fundId, updates))
      updates.slack_team_id = who.teamId
      updates.slack_team_name = who.teamName
    }
  }
  if (patch.signingSecret !== undefined) {
    if (typeof patch.signingSecret !== 'string') throw new SlackSettingsError('The signing secret must be text.')
    const secret = patch.signingSecret.trim()
    if (secret && !/^[0-9a-f]{20,}$/i.test(secret)) throw new SlackSettingsError('That does not look like a Slack signing secret. Copy it from Basic Information in your Slack app.')
    updates.slack_signing_secret_encrypted = secret ? encrypt(secret, await fundDek(admin, fundId, updates)) : null
  }
  if (patch.approvalsEnabled !== undefined) {
    if (typeof patch.approvalsEnabled !== 'boolean') throw new SlackSettingsError('approvalsEnabled must be true or false.')
    updates.slack_approvals_enabled = patch.approvalsEnabled
  }
  if (patch.refresh === true && patch.botToken === undefined) {
    const config = await getSlackConfig(admin, fundId)
    if (!config) throw new SlackSettingsError('No Slack app is set up: save a bot token in Settings → Slack or set SLACK_BOT_TOKEN.')
    try {
      const who = await slackWhoAmI(config.botToken)
      updates.slack_team_id = who.teamId
      updates.slack_team_name = who.teamName
    } catch (e) {
      throw new SlackSettingsError(`Slack did not accept the token (${e instanceof SlackApiError ? e.code : 'no answer'}).`)
    }
  }

  if (updates.slack_approvals_enabled === true) {
    const config = await getSlackConfig(admin, fundId)
    const willHaveSecret = typeof updates.slack_signing_secret_encrypted === 'string'
      || (updates.slack_signing_secret_encrypted !== null && (!!config?.signingSecret || !!envCredential('slack_signing_secret')))
    if (!willHaveSecret) throw new SlackSettingsError('Approving from Slack needs the app\'s signing secret, so a button press can be checked as really coming from Slack. Add it first.')
  }
  if (Object.keys(updates).length === 0) return
  const { error } = await (admin as any).from('fund_settings').update(updates).eq('fund_id', fundId)
  if (error) throw new Error(`Slack settings could not be saved: ${error.message}`)
}

/** Remove the saved Slack app (the environment's, if set, still applies) and every member's link. */
export async function removeSlack(admin: SupabaseClient, fundId: string): Promise<void> {
  const db = admin as any
  await db.from('fund_settings').update({
    slack_bot_token_encrypted: null, slack_signing_secret_encrypted: null, slack_team_id: null, slack_team_name: null, slack_approvals_enabled: false,
  }).eq('fund_id', fundId)
  await db.from('member_slack_links').delete().eq('fund_id', fundId)
}
