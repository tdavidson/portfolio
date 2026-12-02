import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { asksAdmin } from '@/lib/requests/route-access'
import { logActivity } from '@/lib/activity'
import { loadFollowupState, saveFollowupSettings } from '@/lib/requests/followups-service'

/** Follow-up emails to companies that haven't answered the data request: settings and where each company stands. Admins only. */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await asksAdmin(admin, user.id)
  if (access instanceof NextResponse) return access
  try {
    return NextResponse.json(await loadFollowupState(admin, access.fundId))
  } catch (err) {
    console.error('[requests-followups]', err)
    return NextResponse.json({ error: 'Could not load follow-ups. If this is a new install, the 20261202150000 migration may not be applied yet.' }, { status: 500 })
  }
}

/** Change the settings: enabled, subject, body, daysBefore, onDueDate, overdueEveryDays, maxOverdue, cc, bcc, dueDate. */
export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await asksAdmin(admin, user.id)
  if (access instanceof NextResponse) return access

  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  const saved = await saveFollowupSettings(admin, { fundId: access.fundId }, body as Record<string, unknown>)
  if (!saved.ok) return NextResponse.json({ error: saved.error }, { status: 400 })
  logActivity(admin, access.fundId, user.id, 'requests.followups_settings', { fields: Object.keys(body) })
  return NextResponse.json(await loadFollowupState(admin, access.fundId))
}
