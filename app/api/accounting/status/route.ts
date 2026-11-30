import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleStatus, type StatusIssue } from '@/lib/accounting/status'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { hasAccess } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { loadReconciliationStatus } from '@/lib/statement-review/status'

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
  const issue = await adminReviewIssue(admin, user.id, gate.fundId, group).catch(() => null)
  if (issue) status.issues = [...status.issues, issue]
  return NextResponse.json(status)
}

async function adminReviewIssue(admin: ReturnType<typeof createAdminClient>, userId: string, fundId: string, group: string): Promise<StatusIssue | null> {
  const scope = await loadEntityScopeForUser(admin, userId)
  if (!scope || !hasAccess(scope.access, 'lp_capital', 'read', 'lp_tracking')) return null
  const recon = await loadReconciliationStatus(admin, fundId, { vehicle: group, visible: id => canSeeVehicle(scope.access, id) })
  if ('error' in recon) return null
  const v = recon.vehicles[0]
  if (!v) return null
  const q = recon.label
  switch (v.state) {
    case 'missing':
      return { level: 'info', title: `${q}: the administrator's figures aren't in yet`, detail: 'Bring in the quarter from the administrator (a pull, a CSV or its PDFs) and run the statement review before LP reporting goes out.', href: '/funds/review', action: 'Bring in figures' }
    case 'figures_in':
      return { level: 'warning', title: `${q}: the administrator's figures aren't reviewed`, detail: 'They are saved but not checked against your books. Run the statement review.', href: '/funds/review', action: 'Run the review' }
    case 'open': {
      const n = (v.review?.openErrors ?? 0) + (v.review?.openWarnings ?? 0)
      return { level: 'warning', title: `${q}: ${n} administrator break${n === 1 ? '' : 's'} open`, detail: 'Explain, ask or accept each one, then sign off the review.', href: '/funds/review', action: 'Work the breaks' }
    }
    case 'ready':
      return { level: 'info', title: `${q}: the administrator review is ready to sign off`, detail: 'Nothing is open. Sign it off to freeze it before LP reporting goes out.', href: '/funds/review', action: 'Sign off' }
    default:
      return null
  }
}
