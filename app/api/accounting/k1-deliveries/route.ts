import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { rateLimit } from '@/lib/rate-limit'
import { writeK1Delivery } from '@/lib/tax/k1-delivery-writes'
import { outcomeResponse } from '@/lib/service-outcome'
import { assertK1PackageVisible } from '@/lib/accounting/vehicle-visibility'
import { loadLpScope, lpVisible } from '@/lib/access/lp-scope'
import { k1PackageRow, loadK1DeliveryPlan } from '@/lib/tax/k1-reads'

// Furnishing a package's K-1s, and the consent that makes electronic furnishing valid.
//
// GET returns the PLAN: who gets it electronically, who is on paper and why, who already has it.
// The paper list is the deliverable rather than an error state — a fund with three LPs who never
// responded still has three envelopes to post, and this is what says which three.

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const packageId = req.nextUrl.searchParams.get('packageId')
  if (!packageId) return NextResponse.json({ error: 'packageId is required' }, { status: 400 })
  // A package is one entity's — it must be one of the caller's.
  const hiddenPackage = await assertK1PackageVisible(admin, gate, packageId)
  if (hiddenPackage) return hiddenPackage

  const pkg = await k1PackageRow(admin, gate.fundId, packageId)
  if (!pkg) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
  return NextResponse.json(await loadK1DeliveryPlan(admin, gate.fundId, pkg))
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limited = await rateLimit({ key: `k1-deliver:${user.id}`, limit: 30, windowSeconds: 60 })
  if (limited) return limited

  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  const lpEntityId = typeof body?.lpEntityId === 'string' ? body.lpEntityId : ''
  if (!lpEntityId) return NextResponse.json({ error: 'lpEntityId is required' }, { status: 400 })
  // Only for an LP with a position in one of the caller's entities.
  const lp = await loadLpScope(admin, gate)
  if (!lpVisible(lp.entityIds, lpEntityId)) return NextResponse.json({ error: 'Entity not found' }, { status: 404 })

  // Package visibility for a delivery: a package is one entity's — it must be one of the caller's.
  if (body?.action === 'deliver' && typeof body?.packageId === 'string' && body.packageId) {
    const hiddenPackage = await assertK1PackageVisible(admin, gate, body.packageId)
    if (hiddenPackage) return hiddenPackage
  }
  return outcomeResponse(await writeK1Delivery(admin, gate.fundId, user.id, lpEntityId, body))
}
