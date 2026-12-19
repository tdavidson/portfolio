import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { listAffinityWrites, postAffinityWrite, rejectAffinityWrite } from '@/lib/deals/affinity/service'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * What the deal's screens write to the fund's Affinity.
 *   GET  → the writes, newest first (waiting for approval, posted, failed, skipped, rejected).
 *   POST → { writeId, action: 'approve' | 'reject' }. Approve posts it now (also retries a failed one).
 * The same calls as the agent tools deals_affinity_writes and deals_affinity_write_decide.
 */

async function user() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  return user
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const u = await user()
  if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const gate = await assertReadAccess(admin, u.id)
  if (gate instanceof NextResponse) return gate
  return NextResponse.json({ writes: await listAffinityWrites(admin, gate.fundId, { dealId: id, limit: 20 }) })
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const u = await user()
  if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const gate = await assertWriteAccess(admin, u.id)
  if (gate instanceof NextResponse) return gate
  const body = await req.json().catch(() => ({}))
  const writeId = String(body?.writeId ?? '')
  const mine = (await listAffinityWrites(admin, gate.fundId, { dealId: id, limit: 50 })).some(w => w.id === writeId)
  if (!mine) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (body?.action === 'reject') return outcomeResponse(await rejectAffinityWrite(admin, gate.fundId, writeId, u.id))
  if (body?.action === 'approve') return outcomeResponse(await postAffinityWrite(admin, gate.fundId, writeId, u.id))
  return NextResponse.json({ error: 'action must be approve or reject' }, { status: 400 })
}
