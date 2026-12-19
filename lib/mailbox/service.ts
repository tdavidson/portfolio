// What the Settings routes and the MCP tools share: status, the fund switch, disconnect, backfill
// and "check now". Every call acts on the caller's own connections, except the switch and the
// fund's deal intake mailbox (admins; the callers check the role).

import type { SupabaseClient } from '@supabase/supabase-js'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { getMicrosoftCredentials } from '@/lib/microsoft/oauth'
import { backfillStart } from './filter'
import { gmailAccessToken, revokeGoogleToken } from './gmail'
import { graphScopesFor, graphTokens } from './graph'
import {
  deleteConnection, getIntakeConnection, listFundConnections, listOwnConnections, loadConnections, mailboxReadingEnabled, updateConnection,
  type MailboxConnectionView,
} from './connections'
import { gmailPushConfigured, outlookPushUrl, stopPush } from './push'
import { syncConnections, type SyncResult } from './sync'
import type { MailboxConnection, MailboxProvider } from './types'

export const PROVIDERS: MailboxProvider[] = ['gmail', 'outlook']

export interface MailboxStatus {
  enabled: boolean
  providers: { gmail: boolean; outlook: boolean }
  push: { gmail: boolean; outlook: boolean }
  connections: MailboxConnectionView[]
  /** Admins only: every member's connection, without tokens. */
  fund?: (MailboxConnectionView & { userId: string })[]
  /**
   * The fund's deal intake mailbox, read in full whatever the switch says. Members see only its
   * address (it is where pitches go); admins see its state too.
   */
  intake: (MailboxConnectionView & { userId?: string }) | { mailbox: string } | null
}

export async function mailboxStatus(admin: SupabaseClient, fundId: string, userId: string, isAdmin: boolean): Promise<MailboxStatus> {
  const [enabled, google, microsoft, connections, intake] = await Promise.all([
    mailboxReadingEnabled(admin, fundId),
    getGoogleCredentials(admin, fundId),
    getMicrosoftCredentials(admin, fundId),
    listOwnConnections(admin, fundId, userId),
    getIntakeConnection(admin, fundId),
  ])
  return {
    enabled,
    providers: { gmail: !!google, outlook: !!microsoft },
    push: { gmail: gmailPushConfigured(), outlook: !!outlookPushUrl() },
    connections,
    ...(isAdmin ? { fund: await listFundConnections(admin, fundId) } : {}),
    intake: !intake ? null : isAdmin ? intake : { mailbox: intake.mailbox },
  }
}

export async function setMailboxReading(admin: SupabaseClient, fundId: string, enabled: boolean): Promise<void> {
  const { error } = await (admin as any).from('fund_settings').update({ mailbox_reading_enabled: enabled }).eq('fund_id', fundId)
  if (error) throw new Error(`Could not save: ${error.message}`)
}

/**
 * Disconnect the member's own mailbox: stop push, revoke the token where the provider allows it,
 * and delete the connection. Mail already taken stays in Inbound, where it can be deleted.
 */
export async function disconnectMailbox(admin: SupabaseClient, fundId: string, userId: string, provider: MailboxProvider): Promise<boolean> {
  const [conn] = await loadConnections(admin, { fundId, userId, provider, purpose: 'member', includeErrored: true })
  if (!conn) {
    // A connection whose token can no longer be read is still removed.
    const { data } = await (admin as any).from('mailbox_connections').delete().eq('fund_id', fundId).eq('user_id', userId).eq('provider', provider).eq('purpose', 'member').select('id')
    return (data ?? []).length > 0
  }
  await stopAndRevoke(admin, conn)
  await deleteConnection(admin, conn.id)
  return true
}

async function stopAndRevoke(admin: SupabaseClient, conn: MailboxConnection, revoke = true): Promise<void> {
  const fundId = conn.fundId
  try {
    if (conn.provider === 'gmail') {
      const creds = await getGoogleCredentials(admin, fundId)
      if (creds) await stopPush(conn, await gmailAccessToken(conn.refreshToken, creds))
      if (revoke) await revokeGoogleToken(conn.refreshToken)
    } else {
      const creds = await getMicrosoftCredentials(admin, fundId)
      if (creds) await stopPush(conn, (await graphTokens(conn.refreshToken, creds, graphScopesFor(conn.purpose))).accessToken)
    }
  } catch { /* an expired token: nothing to stop or revoke */ }
}

/** Read older mail, back `months` months (1 to 24), on the member's next sync. */
export async function requestBackfill(admin: SupabaseClient, fundId: string, userId: string, provider: MailboxProvider, months: number): Promise<string | null> {
  const { data: row } = await (admin as any).from('mailbox_connections').select('id, provider, cursor')
    .eq('fund_id', fundId).eq('user_id', userId).eq('provider', provider).eq('purpose', 'member').maybeSingle()
  return row ? startBackfill(admin, row, months) : null
}

async function startBackfill(admin: SupabaseClient, row: { id: string; provider: MailboxProvider; cursor: Record<string, string> | null }, months: number): Promise<string> {
  const provider = row.provider
  const from = backfillStart(months)
  const cursor = { ...(row.cursor ?? {}) }
  delete cursor.backfillPage
  // Outlook reads the backfill through fresh delta queries from the new date.
  if (provider === 'outlook') { delete cursor.inbox; delete cursor.sentitems }
  await updateConnection(admin, row.id, { backfill_from: from, backfill_done_at: null, cursor })
  return from
}

/** Read the member's own mailboxes now, for up to `seconds`. */
export async function syncOwnMailboxes(admin: SupabaseClient, fundId: string, userId: string, seconds = 50): Promise<SyncResult[]> {
  const conns = await loadConnections(admin, { fundId, userId, purpose: 'member', includeErrored: true })
  return syncConnections(admin, conns, Date.now() + seconds * 1000)
}

// The fund's deal intake mailbox (admins). Connecting it needs the provider's sign-in page, so that
// is done in Settings > Deal intake mailbox; the rest is shared with the MCP tools.

/** Read the intake mailbox now, for up to `seconds`. Empty when none is connected. */
export async function syncIntakeMailbox(admin: SupabaseClient, fundId: string, seconds = 50): Promise<SyncResult[]> {
  const conns = await loadConnections(admin, { fundId, purpose: 'intake', includeErrored: true })
  return syncConnections(admin, conns, Date.now() + seconds * 1000)
}

/** Read older mail in the intake mailbox, back `months` months, on its next syncs. */
export async function requestIntakeBackfill(admin: SupabaseClient, fundId: string, months: number): Promise<string | null> {
  const { data: row } = await (admin as any).from('mailbox_connections').select('id, provider, cursor')
    .eq('fund_id', fundId).eq('purpose', 'intake').maybeSingle()
  return row ? startBackfill(admin, row, months) : null
}

/** Disconnect the intake mailbox: stop push, revoke the sign-in where possible, delete it. */
export async function disconnectIntake(admin: SupabaseClient, fundId: string): Promise<boolean> {
  const [conn] = await loadConnections(admin, { fundId, purpose: 'intake', includeErrored: true })
  if (conn) {
    // Google revokes per account: keep the sign-in when the same account is also a member's own.
    const { data: shared } = await (admin as any).from('mailbox_connections').select('id')
      .eq('fund_id', fundId).eq('provider', conn.provider).eq('email', conn.email).eq('purpose', 'member').limit(1)
    await stopAndRevoke(admin, conn, !(shared ?? []).length)
  }
  const { data } = await (admin as any).from('mailbox_connections').delete().eq('fund_id', fundId).eq('purpose', 'intake').select('id')
  return (data ?? []).length > 0
}

/**
 * Stop push for the fund's current intake mailbox before a new sign-in replaces it. The old sign-in
 * is not revoked: Google revokes per account, and the same account may also be a member's own.
 */
export async function stopIntakePush(admin: SupabaseClient, fundId: string): Promise<void> {
  const [conn] = await loadConnections(admin, { fundId, purpose: 'intake', includeErrored: true })
  if (conn) await stopAndRevoke(admin, conn, false).catch(() => undefined)
}
