import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendFollowups } from '@/lib/requests/followups-service'
import { cronAuthDenial } from '@/lib/security/cron-auth'

export const maxDuration = 300

/**
 * Daily follow-up emails to portfolio companies that haven't answered the data request, for every
 * fund that turned them on. Started by /api/cron/tick only when some fund has. Each schedule step
 * is recorded in company_followup_sends, so a re-run the same day sends nothing new.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied

  const admin = createAdminClient()
  const { data: funds } = await (admin as any)
    .from('fund_settings')
    .select('fund_id')
    .eq('company_followup_enabled', true) as { data: { fund_id: string }[] | null }

  const results: { fundId: string; sent: number; failed: number; error?: string }[] = []
  for (const { fund_id } of funds ?? []) {
    try {
      const out = await sendFollowups(admin, fund_id, { kind: 'scheduled' })
      results.push({ fundId: fund_id, sent: out.sent, failed: out.failed })
    } catch (err) {
      // One fund failing (no provider, no request yet) must not stop the others.
      results.push({ fundId: fund_id, sent: 0, failed: 0, error: err instanceof Error ? err.message : 'failed' })
    }
  }
  return NextResponse.json({ ok: true, results })
}
