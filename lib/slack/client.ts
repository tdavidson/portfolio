// The fund's Slack app: its credentials, the few Web API calls the digests and approvals need, and
// the signature check on what Slack sends back when someone presses a button.
//
// Each fund brings its own Slack app (DOCS.md "Optional: Slack" has a manifest). Its bot token and
// signing secret are saved in Settings → Slack, encrypted under the fund's data key like the other
// providers' secrets, or set once for the deployment as SLACK_BOT_TOKEN / SLACK_SIGNING_SECRET.
// Scopes: chat:write, im:write, users:read, users:read.email.

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { envCredential } from '@/lib/credentials/env'

export interface SlackConfig {
  botToken: string
  /** Absent: messages still go out, but buttons cannot be verified, so none are shown. */
  signingSecret: string | null
  teamId: string | null
  teamName: string | null
  approvalsEnabled: boolean
  source: 'settings' | 'environment'
}

const SLACK_COLUMNS = 'slack_bot_token_encrypted, slack_signing_secret_encrypted, slack_team_id, slack_team_name, slack_approvals_enabled, encryption_key_encrypted'

async function decryptor(dekEncrypted: string | null | undefined): Promise<((v: string) => string) | null> {
  const kek = process.env.ENCRYPTION_KEY
  if (!kek || !dekEncrypted) return null
  const { decrypt } = await import('@/lib/crypto')
  const dek = decrypt(dekEncrypted, kek)
  return (v: string) => decrypt(v, dek)
}

/** The fund's Slack app, or null when none is set up (Settings or the environment). */
export async function getSlackConfig(admin: SupabaseClient, fundId: string): Promise<SlackConfig | null> {
  const { data: s, error } = await (admin as any).from('fund_settings').select(SLACK_COLUMNS).eq('fund_id', fundId).maybeSingle()
  if (error) return null // migration not applied yet: Slack is simply not set up
  return configFromRow(s)
}

async function configFromRow(s: any): Promise<SlackConfig | null> {
  let botToken: string | null = null
  let signingSecret: string | null = null
  let source: SlackConfig['source'] = 'environment'
  if (s?.slack_bot_token_encrypted) {
    const dec = await decryptor(s.encryption_key_encrypted)
    if (dec) {
      try {
        botToken = dec(s.slack_bot_token_encrypted)
        if (s.slack_signing_secret_encrypted) signingSecret = dec(s.slack_signing_secret_encrypted)
        source = 'settings'
      } catch { botToken = null }
    }
  }
  if (!botToken) {
    botToken = envCredential('slack_bot_token')
    signingSecret = envCredential('slack_signing_secret')
  } else if (!signingSecret) {
    signingSecret = envCredential('slack_signing_secret')
  }
  if (!botToken) return null
  return {
    botToken,
    signingSecret,
    teamId: s?.slack_team_id ?? null,
    teamName: s?.slack_team_name ?? null,
    approvalsEnabled: s?.slack_approvals_enabled === true,
    source,
  }
}

/**
 * The funds whose Slack workspace is this team, with their config. Used by the interactions route,
 * which learns the team from the (not yet verified) payload and then verifies the signature against
 * each candidate's secret.
 */
export async function slackConfigsForTeam(admin: SupabaseClient, teamId: string): Promise<Array<{ fundId: string; config: SlackConfig }>> {
  const { data, error } = await (admin as any).from('fund_settings').select(`fund_id, ${SLACK_COLUMNS}`).eq('slack_team_id', teamId)
  if (error) return []
  const out: Array<{ fundId: string; config: SlackConfig }> = []
  for (const row of (data as any[]) ?? []) {
    const config = await configFromRow(row)
    if (config) out.push({ fundId: row.fund_id, config })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Signatures (https://api.slack.com/authentication/verifying-requests-from-slack)
// ---------------------------------------------------------------------------------------------

/** Slack's request signature over the raw body. Pure, so tests pin it. */
export function slackSignature(secret: string, timestamp: string, rawBody: string): string {
  return `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`
}

/** A request is Slack's when the signature matches and it is under five minutes old. */
export function verifySlackSignature(
  secret: string,
  headers: { timestamp: string | null; signature: string | null },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const { timestamp, signature } = headers
  if (!timestamp || !signature || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(nowSeconds - Number(timestamp)) > 300) return false
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody))
  const given = Buffer.from(signature)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

// ---------------------------------------------------------------------------------------------
// Web API
// ---------------------------------------------------------------------------------------------

export class SlackApiError extends Error {
  constructor(readonly method: string, readonly code: string) {
    super(`Slack ${method} failed: ${code}`)
  }
}

export async function slackApi<T = any>(token: string, method: string, body: Record<string, unknown> = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  const res = await fetchImpl(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new SlackApiError(method, `http_${res.status}`)
  const json = await res.json() as any
  if (!json?.ok) throw new SlackApiError(method, String(json?.error ?? 'unknown_error'))
  return json as T
}

/** Which workspace a token belongs to (auth.test). */
export async function slackWhoAmI(token: string): Promise<{ teamId: string; teamName: string; botUserId: string | null }> {
  const r = await slackApi(token, 'auth.test')
  return { teamId: r.team_id, teamName: r.team ?? r.team_id, botUserId: r.user_id ?? null }
}

/** The Slack user with this email in the workspace, or null. */
export async function slackUserByEmail(token: string, email: string): Promise<{ id: string; name: string } | null> {
  try {
    const r = await slackApi(token, 'users.lookupByEmail', { email })
    if (!r.user || r.user.deleted || r.user.is_bot) return null
    return { id: r.user.id, name: r.user.real_name || r.user.name || r.user.id }
  } catch (e) {
    if (e instanceof SlackApiError && e.code === 'users_not_found') return null
    throw e
  }
}

/** Post a direct message to one Slack user from the fund's app. */
export async function slackDirectMessage(token: string, slackUserId: string, message: { text: string; blocks?: unknown[] }): Promise<{ ts: string; channel: string }> {
  const open = await slackApi(token, 'conversations.open', { users: slackUserId })
  const channel = open.channel?.id
  if (!channel) throw new SlackApiError('conversations.open', 'no_channel')
  const r = await slackApi(token, 'chat.postMessage', { channel, text: message.text, blocks: message.blocks, unfurl_links: false, unfurl_media: false })
  return { ts: r.ts, channel }
}

/** Answer a button press through the response_url Slack sent with it. */
export async function slackRespond(responseUrl: string, body: Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<void> {
  // Only Slack's own hooks: the URL came in a signed request, but check the host all the same.
  const url = new URL(responseUrl)
  if (url.protocol !== 'https:' || !(url.hostname === 'hooks.slack.com' || url.hostname.endsWith('.slack.com'))) {
    throw new Error('response_url is not a Slack URL')
  }
  await fetchImpl(url.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
}
