import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadConnections } from '@/lib/mailbox/connections'
import { sameSecret } from '@/lib/mailbox/push'
import { syncConnections } from '@/lib/mailbox/sync'

export const maxDuration = 60

/**
 * Gmail push, through a Google Cloud Pub/Sub push subscription pointed at
 * /api/mailbox/push/gmail?token=GMAIL_PUBSUB_TOKEN. The notification only says which mailbox
 * changed; the sync reads the change itself, so a forged notification can at most cause a read.
 * Always answers 2xx once the token checks out, so Pub/Sub does not redeliver.
 */
export async function POST(req: NextRequest) {
  if (!sameSecret(req.nextUrl.searchParams.get('token'), process.env.GMAIL_PUBSUB_TOKEN)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  let email: string | null = null
  try {
    const body = await req.json() as { message?: { data?: string } }
    const decoded = JSON.parse(Buffer.from(body.message?.data ?? '', 'base64').toString('utf8')) as { emailAddress?: string }
    email = decoded.emailAddress?.toLowerCase() ?? null
  } catch { /* not a Pub/Sub message */ }
  if (!email) return NextResponse.json({ ok: true })

  const admin = createAdminClient()
  const conns = await loadConnections(admin, { provider: 'gmail', email })
  await syncConnections(admin, conns, Date.now() + 45_000)
  return NextResponse.json({ ok: true })
}
