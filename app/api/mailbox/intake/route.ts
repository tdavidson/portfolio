import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { logActivity } from '@/lib/activity'
import { kickCron } from '@/lib/cron/kick'
import { getIntakeConnection } from '@/lib/mailbox/connections'
import { disconnectIntake, requestIntakeBackfill, syncIntakeMailbox } from '@/lib/mailbox/service'

export const maxDuration = 60

async function gate() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  return { admin, fundId: access.fundId, userId: user.id }
}

/** The fund's deal intake mailbox (admins): its address and state, never a token. */
export async function GET() {
  const g = await gate()
  if (g instanceof NextResponse) return g
  return NextResponse.json({ intake: await getIntakeConnection(g.admin, g.fundId) })
}

/** { action: 'sync' } reads it now; { action: 'backfill', months: 1–24 } reads older mail in the background. */
export async function POST(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const body = await req.json().catch(() => ({}))
  if (body.action === 'sync') {
    const results = await syncIntakeMailbox(g.admin, g.fundId, 45)
    if (!results.length) return NextResponse.json({ error: 'No deal intake mailbox is connected.' }, { status: 404 })
    return NextResponse.json({ ok: true, results })
  }
  if (body.action === 'backfill') {
    const months = Number(body.months)
    if (!Number.isInteger(months) || months < 1 || months > 24) return NextResponse.json({ error: 'months must be 1 to 24' }, { status: 400 })
    const from = await requestIntakeBackfill(g.admin, g.fundId, months)
    if (!from) return NextResponse.json({ error: 'No deal intake mailbox is connected.' }, { status: 404 })
    await kickCron('mailbox-sync')
    return NextResponse.json({ ok: true, from })
  }
  return NextResponse.json({ error: "action must be 'sync' or 'backfill'" }, { status: 400 })
}

/** Disconnect it. Mail already taken stays in Inbound and Deals. */
export async function DELETE() {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const removed = await disconnectIntake(g.admin, g.fundId)
  if (removed) logActivity(g.admin, g.fundId, g.userId, 'settings.mailbox_intake_disconnect', {})
  return NextResponse.json({ ok: true, removed })
}
