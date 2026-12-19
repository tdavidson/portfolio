import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { startMailboxSignIn } from '@/lib/mailbox/connect'

/**
 * Start connecting the fund's deal intake mailbox on Google (admins). Sign in as the intake
 * account itself, such as deals@ on the fund's domain: every message it receives is read.
 */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  return startMailboxSignIn(admin, { fundId: access.fundId, userId: user.id, provider: 'gmail', intake: { sharedMailbox: null } })
}
