import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// management_company domain (lib/access/route-domains.ts). The middleware has already checked the
// caller's grant for this route + method; these resolve identity and keep the demo out of writes.
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { resolveMancoGroupOr400 } from '@/lib/accounting/http-vehicle'
import { loadIntercompanyRegister, recordIntercompanyCharge, settleMancoCharge } from '@/lib/accounting/manco-dashboard'
import { outcomeResponse } from '@/lib/service-outcome'

// GET — the charge register and balances for one management company, plus the counterparties it
// can charge (every other vehicle in the fund). `?group=<manco>`
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const group = await resolveMancoGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  return outcomeResponse(await loadIntercompanyRegister(admin, gate.fundId, group))
}

/**
 * POST — record a charge and post BOTH sides, or settle an accrued one.
 *
 *   { group, action: 'charge',  kind, chargeDate, amount, counterpartyVehicleId, direction, memo? }
 *   { group, action: 'settle',  id, settledDate }
 *
 * `direction` is from the management company's point of view — 'receivable' means the manco is
 * billing the counterparty (the ordinary case: a management fee), 'payable' means the counterparty
 * is billing the manco. Expressing it that way rather than as payer/payee ids means the caller
 * cannot silently get the two the wrong way round, which on an intercompany charge is an error that
 * balances perfectly and is invisible until someone reconciles.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  const group = await resolveMancoGroupOr400(admin, gate, body?.group)
  if (group instanceof NextResponse) return group
  if (body?.action === 'settle') return outcomeResponse(await settleMancoCharge(admin, gate.fundId, user.id, group, body))
  return outcomeResponse(await recordIntercompanyCharge(admin, gate.fundId, user.id, group, body))
}
