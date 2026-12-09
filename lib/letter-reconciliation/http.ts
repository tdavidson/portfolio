import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'

/** The caller, their fund and the vehicle a letter-reconciliation request names (lp_capital, gated by route-domains). */
export async function resolveVehicle(_req: NextRequest, write: boolean, requested: unknown) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const gate = write ? await assertWriteAccess(admin, user.id) : await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return { error: gate }
  const group = await resolveGroupOr400(admin, gate, typeof requested === 'string' ? requested : null)
  if (group instanceof NextResponse) return { error: group }
  const id = await vehicleIdByName(admin, gate.fundId, group)
  if (!id) return { error: NextResponse.json({ error: 'Unknown vehicle' }, { status: 400 }) }
  return { admin, user, fundId: gate.fundId, vehicle: { id, name: group } }
}
