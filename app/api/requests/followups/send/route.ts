import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { asksAdmin } from '@/lib/requests/route-access'
import { rateLimit } from '@/lib/rate-limit'
import { logActivity } from '@/lib/activity'
import { loadFollowupState, previewFollowups, sendFollowups } from '@/lib/requests/followups-service'

/**
 * Send follow-ups now, outside the schedule (admins only).
 * - `preview: true`: the exact emails for the chosen companies, nothing sent.
 * - `test: true`: one email to the admin's own sign-in address, nothing recorded.
 * - otherwise: one email to each chosen company that still hasn't responded.
 * `companyIds` is a list or "all" (every company still owed a response).
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limited = await rateLimit({ key: `send-email:${user.id}`, limit: 20, windowSeconds: 300 })
  if (limited) return limited

  const admin = createAdminClient()
  const access = await asksAdmin(admin, user.id)
  if (access instanceof NextResponse) return access

  const body = await req.json().catch(() => ({})) as Record<string, unknown>
  const ids = body.companyIds
  const companyIds: string[] | 'all' | null = ids === 'all' ? 'all' : Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : null
  if (!companyIds || (Array.isArray(companyIds) && companyIds.length === 0)) {
    return NextResponse.json({ error: 'Choose at least one company.' }, { status: 400 })
  }
  const mode = { kind: 'manual' as const, companyIds, userId: user.id }

  try {
    if (body.preview === true) {
      return NextResponse.json(previewFollowups(await loadFollowupState(admin, access.fundId), mode))
    }
    if (body.test === true) {
      if (!user.email) return NextResponse.json({ error: 'Your account has no email address to send a test to.' }, { status: 400 })
      return NextResponse.json(await sendFollowups(admin, access.fundId, mode, { test: user.email }))
    }
    const out = await sendFollowups(admin, access.fundId, mode)
    logActivity(admin, access.fundId, user.id, 'requests.followups_send', { sent: out.sent, failed: out.failed })
    return NextResponse.json(out)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Send failed' }, { status: 400 })
  }
}
