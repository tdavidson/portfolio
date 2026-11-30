import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// accounting domain (lib/access/route-domains.ts). Fund-level, not per vehicle: the same vendor
// bills every entity of the firm.
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { outcomeResponse } from '@/lib/service-outcome'
import { listVendors, saveVendor, updateVendor } from '@/lib/accounting/vendors'

// GET — the fund's vendors.
export async function GET() {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  return NextResponse.json({ vendors: await listVendors(admin, gate.fundId) })
}

// POST — create (or find by name) a vendor. Body: { name, is1099Eligible?, tinOnFile?, notes? }
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveVendor(admin, gate.fundId, body))
}

// PATCH — update a vendor. Body: { id, name?, is1099Eligible?, tinOnFile?, notes? }
export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await updateVendor(admin, gate.fundId, body))
}
