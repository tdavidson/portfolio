import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleStatus } from '@/lib/accounting/status'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { adminReviewIssue } from '@/lib/accounting/status-admin-review'

// GET — onboarding state, close position, and everything needing attention for a vehicle.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group

  const status = await vehicleStatus(admin, gate.fundId, group)
  // This route is gated on accounting; the administrator review is LP capital, so it is added
  // only for a caller who can open the Statement review page it links to.
  const scope = await loadEntityScopeForUser(admin, user.id).catch(() => null)
  const issue = scope ? await adminReviewIssue(admin, scope.access, gate.fundId, group).catch(() => null) : null
  if (issue) status.issues = [...status.issues, issue]
  return NextResponse.json(status)
}
