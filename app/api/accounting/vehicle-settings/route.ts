import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// accounting domain (lib/access/route-domains.ts). The middleware has already checked the grant.
import { assertWriteAccess, assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { loadVehicleCallSettings, saveVehicleCallSettings } from '@/lib/accounting/vehicle-call-settings'
import { outcomeResponse } from '@/lib/service-outcome'

// Per-vehicle operational settings that aren't part of the books.
//
// Wire instructions for capital-call notices. Kept on the VEHICLE rather than on each call — an
// SPV's bank details are a standing fact, and re-typing them into every call is how one notice
// goes out with a stale account number. The same goes for the LPA's capital call notice period,
// which every drafted notice is checked against (lib/accounting/capital-call-check.ts); changing it
// is admin-only, like the other LPA terms (lib/access/admin-only.ts). Shared with the
// entity_call_settings and set_entity_call_settings tools (lib/accounting/vehicle-call-settings.ts).
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  return NextResponse.json(await loadVehicleCallSettings(admin, gate.fundId, group))
}

// PATCH — { wireInstructions?, callNoticeDays?, callNoticeBasis? }
export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  const group = await resolveGroupOr400(admin, gate, body?.group ?? req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  return outcomeResponse(await saveVehicleCallSettings(admin, gate.fundId, group, {
    wireInstructions: body?.wireInstructions, callNoticeDays: body?.callNoticeDays, callNoticeBasis: body?.callNoticeBasis,
  }))
}
