import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cronAuthDenial } from '@/lib/security/cron-auth'
import { loadConnections } from '@/lib/mailbox/connections'
import { syncConnections } from '@/lib/mailbox/sync'

export const maxDuration = 300

/**
 * Daily catch-up for mailbox reading: reads every connected mailbox in funds that turned it on
 * (the sync skips the rest), carries on any backfill, and renews push. Started by /api/cron/tick
 * only when some mailbox is connected, and kicked when a member asks for a backfill.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied
  const admin = createAdminClient()
  const conns = await loadConnections(admin, { includeErrored: true })
  const results = await syncConnections(admin, conns, Date.now() + 270_000)
  return NextResponse.json({ ok: true, results: results.map(r => ({ provider: r.provider, looked: r.looked, taken: r.taken, done: r.done, error: r.error })) })
}
