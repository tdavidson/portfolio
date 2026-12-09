import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendWeeklyDigests } from '@/lib/digest/weekly'
import { cronAuthDenial } from '@/lib/security/cron-auth'

export const maxDuration = 300

/**
 * The weekly digest (lib/digest/weekly.ts) to every member who opted in. Started by /api/cron/tick on
 * Mondays (UTC) only when someone has. A member already sent today's is skipped, so a re-run sends
 * nothing new.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied
  const result = await sendWeeklyDigests(createAdminClient(), { deadline: Date.now() + 240_000 })
  return NextResponse.json({ ok: true, ...result })
}
