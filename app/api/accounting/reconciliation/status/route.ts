import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_capital domain, gated on the lp_tracking switch, read level (lib/access/route-domains.ts):
// it reports where each vehicle's administrator review stands and changes nothing.
import { assertReadAccess } from '@/lib/api-helpers'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { canSeeVehicle } from '@/lib/access/scope'
import { loadReconciliationStatus } from '@/lib/statement-review/status'

// GET ?quarter_end=YYYY-MM-DD → every vehicle the caller can see, and where checking its
// administrator stands for the quarter: figures in, reviewed, breaks open, signed off.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const quarterEnd = req.nextUrl.searchParams.get('quarter_end') || undefined
  const result = await loadReconciliationStatus(admin, gate.fundId, {
    visible: id => canSeeVehicle(scope.access, id),
    quarterEnd,
  })
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: 400 })
  return NextResponse.json(result)
}
