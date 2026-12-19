import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { startMailboxSignIn } from '@/lib/mailbox/connect'
import { isMailboxAddress } from '@/lib/mailbox/oauth'

/**
 * Start connecting the fund's deal intake mailbox on Microsoft 365 (admins). ?shared=<address>
 * reads a shared mailbox the admin signing in has access to (no licence needed for it); without
 * it, sign in as the intake mailbox itself.
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const shared = req.nextUrl.searchParams.get('shared')?.trim() || null
  if (shared && !isMailboxAddress(shared)) return NextResponse.json({ error: 'shared must be an email address' }, { status: 400 })
  return startMailboxSignIn(admin, { fundId: access.fundId, userId: user.id, provider: 'outlook', intake: { sharedMailbox: shared } })
}
