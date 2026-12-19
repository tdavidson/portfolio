import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { mailboxReadingEnabled } from '@/lib/mailbox/connections'
import { startMailboxSignIn } from '@/lib/mailbox/connect'

/** Start connecting the signed-in member's own Microsoft 365 mailbox with read access (mailbox reading). */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  if (!(await mailboxReadingEnabled(admin, access.fundId))) {
    return NextResponse.json({ error: 'Mailbox reading is turned off for this fund. An admin turns it on in Settings.' }, { status: 403 })
  }
  return startMailboxSignIn(admin, { fundId: access.fundId, userId: user.id, provider: 'outlook' })
}
