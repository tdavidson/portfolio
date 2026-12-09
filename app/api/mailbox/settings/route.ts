import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { logActivity } from '@/lib/activity'
import { setMailboxReading } from '@/lib/mailbox/service'

/** Turn mailbox reading on or off for the fund (admins). Off stops every mailbox being read. */
export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const body = await req.json().catch(() => ({}))
  if (typeof body.enabled !== 'boolean') return NextResponse.json({ error: 'enabled must be true or false' }, { status: 400 })
  await setMailboxReading(admin, access.fundId, body.enabled)
  logActivity(admin, access.fundId, user.id, 'settings.mailbox_reading', { enabled: body.enabled })
  return NextResponse.json({ ok: true, enabled: body.enabled })
}
