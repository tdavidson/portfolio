import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { refuseWithoutCarryAccess } from '@/lib/tax/access'
import { assertReadAccess } from '@/lib/api-helpers'
import { k1PackageRow, loadStateWorklist } from '@/lib/tax/k1-reads'
import { assertK1PackageVisible } from '@/lib/accounting/vehicle-visibility'

// Which states have partners, and how much was allocated to each.
//
// A worklist, not an answer. Composite-return eligibility, withholding rates and thresholds
// differ by state and change yearly; encoding them would produce something authoritative-looking
// and quietly stale. This reports what the books know and leaves the rules to whoever applies
// them.

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  // Per-partner K-1 figures include the GP's — see lib/tax/access.ts.
  const carryGate = await refuseWithoutCarryAccess(admin, gate, user.id)
  if (carryGate) return carryGate

  const packageId = req.nextUrl.searchParams.get('packageId')
  if (!packageId) return NextResponse.json({ error: 'packageId is required' }, { status: 400 })
  // A package is one entity's — it must be one of the caller's.
  const hiddenPackage = await assertK1PackageVisible(admin, gate, packageId)
  if (hiddenPackage) return hiddenPackage

  const pkg = await k1PackageRow(admin, gate.fundId, packageId)
  if (!pkg) return NextResponse.json({ error: 'Package not found' }, { status: 404 })
  return NextResponse.json(await loadStateWorklist(admin, gate.fundId, pkg))
}
