// Push for connected mailboxes, so new portfolio mail arrives within minutes instead of at the next
// daily run. Optional on both sides: without it the daily worker still catches up.
//
// Gmail: a watch on the mailbox publishes to a Google Cloud Pub/Sub topic (GMAIL_PUBSUB_TOPIC, e.g.
// projects/my-project/topics/mailbox), whose push subscription calls /api/mailbox/push/gmail with
// ?token=GMAIL_PUBSUB_TOKEN. A watch lasts seven days; the daily run renews it.
// Outlook: a Graph subscription on the inbox calls /api/mailbox/push/outlook. It lasts under three
// days; the daily run renews it. Graph needs a public https address, so local installs go without.

import { randomBytes, timingSafeEqual } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { appBaseUrl } from '@/lib/microsoft/oauth'
import { gmailStop, gmailWatch } from './gmail'
import { graphMailboxPath, graphRenew, graphSubscribe, graphUnsubscribe } from './graph'
import { updateConnection } from './connections'
import type { MailboxConnection } from './types'

/** Renew when less than this is left. The daily run must always come round before a lapse. */
const RENEW_WITHIN_MS = 36 * 3_600_000

export function gmailPushConfigured(): boolean {
  return !!process.env.GMAIL_PUBSUB_TOPIC && !!process.env.GMAIL_PUBSUB_TOKEN
}

export function outlookPushUrl(): string | null {
  const base = appBaseUrl()
  return base.startsWith('https://') ? `${base}/api/mailbox/push/outlook` : null
}

/** Constant-time comparison for the push secrets. */
export function sameSecret(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function expiresSoon(at: string | null): boolean {
  return !at || new Date(at).getTime() - Date.now() < RENEW_WITHIN_MS
}

/** Start or renew push for a connection, when this install has it set up. */
export async function ensurePush(admin: SupabaseClient, conn: MailboxConnection, accessToken: string): Promise<void> {
  if (!expiresSoon(conn.pushExpiresAt)) return
  if (conn.provider === 'gmail') {
    if (!gmailPushConfigured()) return
    const w = await gmailWatch(accessToken, process.env.GMAIL_PUBSUB_TOPIC!)
    await updateConnection(admin, conn.id, { push_id: 'watch', push_expires_at: w.expiration })
    return
  }
  const url = outlookPushUrl()
  if (!url) return
  if (conn.pushId) {
    const renewed = await graphRenew(accessToken, conn.pushId).catch(() => null)
    if (renewed) { await updateConnection(admin, conn.id, { push_expires_at: renewed }); return }
  }
  const clientState = randomBytes(24).toString('base64url')
  const s = await graphSubscribe(accessToken, url, clientState, graphMailboxPath(conn.mailboxAddress))
  await updateConnection(admin, conn.id, { push_id: s.id, push_client_state: clientState, push_expires_at: s.expiresAt })
}

/** Stop push before a connection is removed. Best effort. */
export async function stopPush(conn: MailboxConnection, accessToken: string): Promise<void> {
  if (!conn.pushId) return
  if (conn.provider === 'gmail') await gmailStop(accessToken)
  else await graphUnsubscribe(accessToken, conn.pushId)
}
