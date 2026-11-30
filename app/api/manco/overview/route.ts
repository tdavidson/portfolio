import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// management_company domain (lib/access/route-domains.ts). The middleware has already checked the
// caller's grant for this route + method.
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveMancoGroupOr400 } from '@/lib/accounting/http-vehicle'
import { loadMancoDashboard } from '@/lib/accounting/manco-dashboard'

/**
 * GET — the management company dashboard, in one request. `?group=<manco>&start=&end=`
 *
 * Cash, the quarterly revenue/expense cycle, the expense breakdown, the intercompany balances and
 * the charge register all in one payload, because they are one screen and four round trips to
 * render it is four chances for it to half-load.
 *
 * DEFAULT WINDOW: the trailing eight quarters, ending today. Two years is the shortest window in
 * which a quarterly cycle reads as a cycle — one year is four points, and four points do not show
 * you that last Q3's fee never arrived. It ends today rather than at the last closed period because
 * this is an operating view: a firm looking at its own cash wants this month included, unclosed.
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const sp = req.nextUrl.searchParams
  const group = await resolveMancoGroupOr400(admin, gate, sp.get('group'))
  if (group instanceof NextResponse) return group

  return NextResponse.json(await loadMancoDashboard(admin, gate.fundId, group, sp.get('start'), sp.get('end')))
}
