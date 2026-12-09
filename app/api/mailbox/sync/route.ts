import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { syncOwnMailboxes } from '@/lib/mailbox/service'

export const maxDuration = 60

/** "Check now": read the caller's own connected mailboxes. */
export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const results = await syncOwnMailboxes(admin, access.fundId, user.id, 45)
  return NextResponse.json({ ok: true, results })
}
