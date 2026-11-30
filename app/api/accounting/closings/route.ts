import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_capital domain (lib/access/route-domains.ts). The middleware has already checked the caller's
// grant for this route + method; these resolve identity and keep the demo out of writes.
import { assertWriteAccess, assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { listClosings, createClosing, updateClosing, deleteClosing } from '@/lib/accounting/closings'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * A vehicle's closings and who was admitted at each.
 *
 *   GET    ?group=            → closings for the vehicle, oldest first, each with its members;
 *                                plus the vehicle's partners not admitted at any close.
 *   POST   { name, closeDate, notes? }
 *   PATCH  { id, name?, closeDate?, notes?, members?: lpEntityId[] }
 *                              → `members` replaces the admitted set. An entity can be admitted at
 *                                one close per vehicle, so adding it here removes it from another.
 *   DELETE { id }             → the closing and its memberships. Commitments are untouched.
 */

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  const vehicleId = await vehicleIdByName(admin, gate.fundId, group)
  return outcomeResponse(await listClosings(admin, gate.fundId, group, vehicleId))
}

async function writeCtx(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return { error: gate }
  const body = await req.json().catch(() => ({}))
  const group = await resolveGroupOr400(admin, gate, body?.group ?? req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return { error: group }
  const vehicleId = await vehicleIdByName(admin, gate.fundId, group)
  if (!vehicleId) return { error: NextResponse.json({ error: 'Vehicle not found' }, { status: 404 }) }
  return { error: undefined, admin: admin as any, fundId: gate.fundId as string, vehicleId, body }
}

export async function POST(req: NextRequest) {
  const c = await writeCtx(req)
  if (c.error) return c.error
  const { admin, fundId, vehicleId, body } = c
  return outcomeResponse(await createClosing(admin, fundId, vehicleId, body))
}

export async function PATCH(req: NextRequest) {
  const c = await writeCtx(req)
  if (c.error) return c.error
  const { admin, fundId, vehicleId, body } = c
  return outcomeResponse(await updateClosing(admin, fundId, vehicleId, body))
}

export async function DELETE(req: NextRequest) {
  const c = await writeCtx(req)
  if (c.error) return c.error
  const { admin, fundId, vehicleId, body } = c
  return outcomeResponse(await deleteClosing(admin, fundId, vehicleId, typeof body?.id === 'string' ? body.id : ''))
}
