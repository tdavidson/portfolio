import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_relations domain (lib/access/route-domains.ts). The middleware has already checked the grant.
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { loadLpScope } from '@/lib/access/lp-scope'
import { outcomeResponse } from '@/lib/service-outcome'
import { listLpMessages, replyToLpMessage, setLpMessageStatus } from '@/lib/lps/messages'

// The GP's LP message inbox — threads started by LPs from their portal's Contact form, and the
// fund's replies to them.
//
//   GET                            → every message, newest first, with its replies nested
//   POST  { replyTo, body }        → reply to an inbound message: emails the LP (Cc their
//                                    authorized users), records the outbound row, resolves the thread
//   PATCH { id, status }           → open / resolved
//
// The work is in lib/lps/messages.ts, which the lp_messages tools call too.

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient() as any
  const access = await assertReadAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  // Only messages from or to investors the caller can see.
  const lp = await loadLpScope(admin, access)
  return NextResponse.json(await listLpMessages(admin, access.fundId, lp.investorIds))
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient() as any
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const body = await req.json().catch(() => ({}))
  const lp = await loadLpScope(admin, access)
  return outcomeResponse(await replyToLpMessage(admin, { fundId: access.fundId, userId: user.id }, lp.investorIds, body ?? {}))
}

export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient() as any
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const body = await req.json().catch(() => ({}))
  // Only a message from or to an investor the caller can see.
  const lp = await loadLpScope(admin, access)
  return outcomeResponse(await setLpMessageStatus(admin, access.fundId, lp.investorIds, body ?? {}))
}
