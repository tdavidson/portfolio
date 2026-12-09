// What the Settings routes and the MCP tools share: status, the fund switch, disconnect, backfill
// and "check now". Every call acts on the caller's own connections, except the switch (admins).

import type { SupabaseClient } from '@supabase/supabase-js'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { getMicrosoftCredentials } from '@/lib/microsoft/oauth'
import { backfillStart } from './filter'
import { gmailAccessToken, revokeGoogleToken } from './gmail'
import { graphTokens } from './graph'
import {
  deleteConnection, listFundConnections, listOwnConnections, loadConnections, mailboxReadingEnabled, updateConnection,
  type MailboxConnectionView,
} from './connections'
import { gmailPushConfigured, outlookPushUrl, stopPush } from './push'
import { syncConnections, type SyncResult } from './sync'
import type { MailboxProvider } from './types'

export const PROVIDERS: MailboxProvider[] = ['gmail', 'outlook']

export interface MailboxStatus {
  enabled: boolean
  providers: { gmail: boolean; outlook: boolean }
  push: { gmail: boolean; outlook: boolean }
  connections: MailboxConnectionView[]
  /** Admins only: every member's connection, without tokens. */
  fund?: (MailboxConnectionView & { userId: string })[]
}

export async function mailboxStatus(admin: SupabaseClient, fundId: string, userId: string, isAdmin: boolean): Promise<MailboxStatus> {
  const [enabled, google, microsoft, connections] = await Promise.all([
    mailboxReadingEnabled(admin, fundId),
    getGoogleCredentials(admin, fundId),
    getMicrosoftCredentials(admin, fundId),
    listOwnConnections(admin, fundId, userId),
  ])
  return {
    enabled,
    providers: { gmail: !!google, outlook: !!microsoft },
    push: { gmail: gmailPushConfigured(), outlook: !!outlookPushUrl() },
    connections,
    ...(isAdmin ? { fund: await listFundConnections(admin, fundId) } : {}),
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
  const [conn] = await loadConnections(admin, { fundId, userId, provider, includeErrored: true })
  if (!conn) {
    // A connection whose token can no longer be read is still removed.
    const { data } = await (admin as any).from('mailbox_connections').delete().eq('fund_id', fundId).eq('user_id', userId).eq('provider', provider).select('id')
    return (data ?? []).length > 0
  }
  try {
    if (conn.provider === 'gmail') {
      const creds = await getGoogleCredentials(admin, fundId)
      if (creds) await stopPush(conn, await gmailAccessToken(conn.refreshToken, creds))
      await revokeGoogleToken(conn.refreshToken)
    } else {
      const creds = await getMicrosoftCredentials(admin, fundId)
      if (creds) await stopPush(conn, (await graphTokens(conn.refreshToken, creds)).accessToken)
    }
  } catch { /* an expired token: nothing to stop or revoke */ }
  await deleteConnection(admin, conn.id)
  return true
}

/** Read older mail, back `months` months (1 to 24), on the member's next sync. */
export async function requestBackfill(admin: SupabaseClient, fundId: string, userId: string, provider: MailboxProvider, months: number): Promise<string | null> {
  const { data: row } = await (admin as any).from('mailbox_connections').select('id, cursor')
    .eq('fund_id', fundId).eq('user_id', userId).eq('provider', provider).maybeSingle()
  if (!row) return null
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
  const conns = await loadConnections(admin, { fundId, userId, includeErrored: true })
  return syncConnections(admin, conns, Date.now() + seconds * 1000)
}
