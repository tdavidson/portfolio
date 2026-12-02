import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { dbError } from '@/lib/api-error'
import { logActivity } from '@/lib/activity'
import { expireTag } from '@/lib/cache/tags'

/**
 * Disconnect the fund's Outlook mailbox. Clears the saved sign-in only; the Microsoft app
 * credentials stay so an admin can reconnect. A provider still set to outlook then fails each send
 * with "Outlook not connected" until someone reconnects or picks another provider.
 */
export async function DELETE() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access

  const { error } = await (admin as any)
    .from('fund_settings')
    .update({ microsoft_refresh_token_encrypted: null, microsoft_account_email: null })
    .eq('fund_id', access.fundId)
  if (error) return dbError(error, 'settings-outlook')

  logActivity(admin, access.fundId, user.id, 'settings.outlook_disconnect', {})
  expireTag('fund-settings')
  return NextResponse.json({ ok: true })
}
