import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolveFund } from '@/lib/api-helpers'
import { logActivity } from '@/lib/activity'
import { disconnectMailbox, mailboxStatus, PROVIDERS } from '@/lib/mailbox/service'
import type { MailboxProvider } from '@/lib/mailbox/types'

/** Mailbox reading: the fund switch, and the caller's own connected mailboxes. The switch is set at /api/mailbox/settings. */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await resolveFund(admin, user.id)
  if (access instanceof NextResponse) return access
  return NextResponse.json(await mailboxStatus(admin, access.fundId, user.id, access.role === 'admin'))
}

/** Disconnect the caller's own mailbox (?provider=gmail|outlook). */
export async function DELETE(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await resolveFund(admin, user.id)
  if (access instanceof NextResponse) return access
  const provider = req.nextUrl.searchParams.get('provider') as MailboxProvider | null
  if (!provider || !PROVIDERS.includes(provider)) return NextResponse.json({ error: 'provider must be gmail or outlook' }, { status: 400 })
  const removed = await disconnectMailbox(admin, access.fundId, user.id, provider)
  if (removed) logActivity(admin, access.fundId, user.id, 'settings.mailbox_disconnect', { provider })
  return NextResponse.json({ ok: true, removed })
}
