// GET ?group=X — deal-by-deal (American) carry for a vehicle.
//
// For each company the vehicle holds, its total invested / realized / remaining value comes from
// the portfolio tracker (the source of truth for exits — the ledger pools realized gains), and
// `dealByDealCarry` computes the GP's per-deal carry entitlement: carry on each deal's gain over
// its fully-loaded cost (cost basis + its share of fund expenses). A per-deal view: the split of an
// actual distribution runs the waterfall on the realized deals (lib/accounting/realized-capital.ts),
// and the whole-fund clawback (carry paid vs. accrued) is surfaced separately on the GP panel.

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { loadDealCarry } from '@/lib/accounting/deal-carry-load'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group

  return NextResponse.json(await loadDealCarry(admin, gate.fundId, group))
}
