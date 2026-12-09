import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { kickCron } from '@/lib/cron/kick'
import { PROVIDERS, requestBackfill } from '@/lib/mailbox/service'
import type { MailboxProvider } from '@/lib/mailbox/types'

/** Read older portfolio mail from the caller's own mailbox: { provider, months: 1–24 }. */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const body = await req.json().catch(() => ({}))
  const provider = body.provider as MailboxProvider
  const months = Number(body.months)
  if (!PROVIDERS.includes(provider)) return NextResponse.json({ error: 'provider must be gmail or outlook' }, { status: 400 })
  if (!Number.isFinite(months) || months < 1 || months > 24) return NextResponse.json({ error: 'months must be 1 to 24' }, { status: 400 })
  const from = await requestBackfill(admin, access.fundId, user.id, provider, months)
  if (!from) return NextResponse.json({ error: 'Connect that mailbox first.' }, { status: 404 })
  await kickCron('mailbox-sync')
  return NextResponse.json({ ok: true, from })
}
