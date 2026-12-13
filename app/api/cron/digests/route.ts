import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendDigests } from '@/lib/digest/send'
import { cronAuthDenial } from '@/lib/security/cron-auth'

export const maxDuration = 300

/**
 * Members' daily and weekly digests (lib/digest/send.ts), by email and Slack. Started by
 * /api/cron/tick only when some member has a digest on. A digest already sent today is skipped,
 * so a re-run sends nothing new.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied
  const result = await sendDigests(createAdminClient(), { deadline: Date.now() + 240_000 })
  return NextResponse.json({ ok: true, ...result })
}
