import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { drainMemoQueue } from '@/lib/memo-agent/worker'
import { kickWorker } from '@/lib/memo-agent/kick'
import { cronAuthDenial } from '@/lib/security/cron-auth'

/**
 * Memo Agent worker, over HTTP. Jobs queued from a request run in that request's function instead
 * (lib/memo-agent/start.ts); this route serves the daily /api/cron/tick, a run handing off a long
 * queue, and the importers that still kick (lib/memo-agent/kick.ts). The drain itself is
 * lib/memo-agent/worker.ts.
 *
 * Auth: same `Authorization: Bearer ${CRON_SECRET}` pattern as the
 * deals-digest cron.
 */
export async function GET(req: NextRequest) {
  // Fail-closed: an unset CRON_SECRET means the endpoint refuses traffic.
  // The prior "if cronSecret then check" pattern silently opened the worker
  // to anonymous callers in any environment where the env var wasn't set
  // (PR previews, staging, misconfigured prod).
  const denied = cronAuthDenial(req)
  if (denied) return denied

  // Arrival, so a kick that reached the worker can be told apart from one that never did.
  console.log('[memo-agent-worker] started')

  const result = await drainMemoQueue(createAdminClient(), { source: 'cron' })
  if (result.error) {
    return NextResponse.json({ error: 'An unexpected error occurred.', processed: result.processed }, { status: 500 })
  }
  if (!result.morePending) {
    return NextResponse.json({ ok: true, idle: result.processed === 0, processed: result.processed })
  }

  // Time budget hit with jobs likely still pending — kick a fresh invocation to
  // continue the drain immediately rather than waiting for the next cron tick.
  await kickWorker()
  return NextResponse.json({ ok: true, processed: result.processed, handedOff: true })
}
