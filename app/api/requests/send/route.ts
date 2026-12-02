import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { rateLimit } from '@/lib/rate-limit'
import { logActivity } from '@/lib/activity'
import { sendDataRequest } from '@/lib/requests/send'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // Rate limit email sending: 20 per 5 minutes per user
  const limited = await rateLimit({ key: `send-email:${user.id}`, limit: 20, windowSeconds: 300 })
  if (limited) return limited

  const admin = createAdminClient()

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const { data: membership } = await admin
    .from('fund_members')
    .select('fund_id, role')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 403 })
  if (membership.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
  const out = await sendDataRequest(admin, { fundId: membership.fund_id, userId: user.id }, body)
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: 400 })
  const recipients = Array.isArray(body.recipients) ? body.recipients : []

  logActivity(admin, membership.fund_id, user.id, 'requests.send', { recipientCount: recipients.length })

  return NextResponse.json(out.value)
}
