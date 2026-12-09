// Stored mailbox connections (mailbox_connections). Refresh tokens are encrypted with the fund's
// data key and only ever decrypted here, on the server, with the service-role client.

import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/crypto'
import { getFundDek, getOrCreateFundDek } from '@/lib/credentials/fund-dek'
import type { MailboxConnection, MailboxProvider } from './types'

const COLUMNS = 'id, fund_id, user_id, provider, email, refresh_token_encrypted, status, last_error, cursor, push_id, push_client_state, push_expires_at, backfill_from, backfill_done_at, last_synced_at, messages_taken'

/** What a member sees of a connection: never the token. */
export interface MailboxConnectionView {
  provider: MailboxProvider
  email: string
  status: MailboxConnection['status']
  lastError: string | null
  lastSyncedAt: string | null
  messagesTaken: number
  backfillFrom: string | null
  backfillDoneAt: string | null
  pushActive: boolean
}

export function toView(row: any): MailboxConnectionView {
  return {
    provider: row.provider,
    email: row.email,
    status: row.status,
    lastError: row.last_error ?? null,
    lastSyncedAt: row.last_synced_at ?? null,
    messagesTaken: row.messages_taken ?? 0,
    backfillFrom: row.backfill_from ?? null,
    backfillDoneAt: row.backfill_done_at ?? null,
    pushActive: !!row.push_expires_at && new Date(row.push_expires_at).getTime() > Date.now(),
  }
}

function fromRow(row: any, dek: string): MailboxConnection {
  return {
    id: row.id,
    fundId: row.fund_id,
    userId: row.user_id,
    provider: row.provider,
    email: row.email,
    refreshToken: decrypt(row.refresh_token_encrypted, dek),
    status: row.status,
    cursor: row.cursor ?? null,
    pushId: row.push_id ?? null,
    pushClientState: row.push_client_state ?? null,
    pushExpiresAt: row.push_expires_at ?? null,
    backfillFrom: row.backfill_from ?? null,
    backfillDoneAt: row.backfill_done_at ?? null,
    lastSyncedAt: row.last_synced_at ?? null,
    messagesTaken: row.messages_taken ?? 0,
  }
}

/** Whether the fund has turned mailbox reading on (off by default). */
export async function mailboxReadingEnabled(admin: SupabaseClient, fundId: string): Promise<boolean> {
  const { data } = await (admin as any).from('fund_settings').select('mailbox_reading_enabled').eq('fund_id', fundId).maybeSingle()
  return data?.mailbox_reading_enabled === true
}

/** The member's own connections, as they may see them. */
export async function listOwnConnections(admin: SupabaseClient, fundId: string, userId: string): Promise<MailboxConnectionView[]> {
  const { data } = await (admin as any).from('mailbox_connections').select(COLUMNS).eq('fund_id', fundId).eq('user_id', userId).order('provider')
  return (data ?? []).map(toView)
}

/** Every connection in the fund, for an admin: who connected what, never a token. */
export async function listFundConnections(admin: SupabaseClient, fundId: string): Promise<(MailboxConnectionView & { userId: string })[]> {
  const { data } = await (admin as any).from('mailbox_connections').select(COLUMNS).eq('fund_id', fundId).order('email')
  return (data ?? []).map((r: any) => ({ ...toView(r), userId: r.user_id }))
}

/** Active connections, decrypted, for the sync. Filter by fund, user, provider or push id. */
export async function loadConnections(
  admin: SupabaseClient,
  filter: { fundId?: string; userId?: string; provider?: MailboxProvider; email?: string; pushId?: string; includeErrored?: boolean },
): Promise<MailboxConnection[]> {
  let q = (admin as any).from('mailbox_connections').select(COLUMNS)
  q = filter.includeErrored ? q.in('status', ['active', 'error']) : q.eq('status', 'active')
  if (filter.fundId) q = q.eq('fund_id', filter.fundId)
  if (filter.userId) q = q.eq('user_id', filter.userId)
  if (filter.provider) q = q.eq('provider', filter.provider)
  if (filter.email) q = q.eq('email', filter.email.toLowerCase())
  if (filter.pushId) q = q.eq('push_id', filter.pushId)
  const { data } = await q
  const deks = new Map<string, string | null>()
  const out: MailboxConnection[] = []
  for (const row of data ?? []) {
    if (!deks.has(row.fund_id)) deks.set(row.fund_id, await getFundDek(admin, row.fund_id))
    const dek = deks.get(row.fund_id)
    if (!dek) continue
    try { out.push(fromRow(row, dek)) } catch { /* a token the key no longer opens: leave it for reconnecting */ }
  }
  return out
}

/** Save (or replace) a member's connection after they sign in. */
export async function saveConnection(admin: SupabaseClient, input: {
  fundId: string; userId: string; provider: MailboxProvider; email: string; refreshToken: string; backfillFrom: string | null
}): Promise<void> {
  const dek = await getOrCreateFundDek(admin, input.fundId)
  const { error } = await (admin as any).from('mailbox_connections').upsert({
    fund_id: input.fundId,
    user_id: input.userId,
    provider: input.provider,
    email: input.email.toLowerCase(),
    refresh_token_encrypted: encrypt(input.refreshToken, dek),
    status: 'active',
    last_error: null,
    cursor: null,
    push_id: null,
    push_client_state: null,
    push_expires_at: null,
    backfill_from: input.backfillFrom,
    backfill_done_at: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'fund_id,user_id,provider' })
  if (error) throw new Error(`Could not save the mailbox connection: ${error.message}`)
}

export async function updateConnection(admin: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  await (admin as any).from('mailbox_connections').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id)
}

/** A rotated refresh token (Microsoft may return a new one on each refresh). */
export async function storeRotatedToken(admin: SupabaseClient, conn: MailboxConnection, refreshToken: string): Promise<void> {
  if (refreshToken === conn.refreshToken) return
  const dek = await getFundDek(admin, conn.fundId)
  if (!dek) return
  await updateConnection(admin, conn.id, { refresh_token_encrypted: encrypt(refreshToken, dek) })
  conn.refreshToken = refreshToken
}

export async function deleteConnection(admin: SupabaseClient, id: string): Promise<void> {
  await (admin as any).from('mailbox_connections').delete().eq('id', id)
}
