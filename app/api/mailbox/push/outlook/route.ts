import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadConnections } from '@/lib/mailbox/connections'
import { sameSecret } from '@/lib/mailbox/push'
import { syncConnections } from '@/lib/mailbox/sync'

export const maxDuration = 60

/** Graph checks a new subscription's address by sending a validation token to echo back. */
function validation(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('validationToken')
  return token ? new NextResponse(token, { status: 200, headers: { 'Content-Type': 'text/plain' } }) : null
}

export async function GET(req: NextRequest) {
  return validation(req) ?? NextResponse.json({ ok: true })
}

/**
 * Microsoft Graph change notifications for connected Outlook mailboxes. Each notification names
 * its subscription and carries the secret set when it was made (clientState); one that does not
 * match a connection is ignored. The sync reads the change itself.
 */
export async function POST(req: NextRequest) {
  const v = validation(req)
  if (v) return v
  const body = await req.json().catch(() => ({})) as { value?: { subscriptionId?: string; clientState?: string }[] }
  const admin = createAdminClient()
  const seen = new Set<string>()
  const conns = []
  for (const n of body.value ?? []) {
    if (!n.subscriptionId || seen.has(n.subscriptionId)) continue
    seen.add(n.subscriptionId)
    const [conn] = await loadConnections(admin, { provider: 'outlook', pushId: n.subscriptionId })
    if (conn && sameSecret(n.clientState, conn.pushClientState)) conns.push(conn)
  }
  if (conns.length) await syncConnections(admin, conns, Date.now() + 45_000)
  return new NextResponse(null, { status: 202 })
}
