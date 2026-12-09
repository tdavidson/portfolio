import { NextRequest, NextResponse } from 'next/server'
// lp_capital under the LP letters switch (lib/access/route-domains.ts): GET read, PUT write.
import { outcomeResponse } from '@/lib/service-outcome'
import { resolveVehicle } from '@/lib/letter-reconciliation/http'
import { loadLetterCheckSettings, saveLetterCheckSettings } from '@/lib/letter-reconciliation/settings'

//   GET ?group=…                     → { mode: advisory | required, tolerance }
//   PUT { group, mode?, tolerance? } → save; a field left out keeps its value

export async function GET(req: NextRequest) {
  const r = await resolveVehicle(req, false, req.nextUrl.searchParams.get('group'))
  if ('error' in r) return r.error
  return NextResponse.json(await loadLetterCheckSettings(r.admin, r.fundId, r.vehicle.id))
}

export async function PUT(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const r = await resolveVehicle(req, true, body?.group)
  if ('error' in r) return r.error
  const { group: _group, ...settings } = body ?? {}
  return outcomeResponse(await saveLetterCheckSettings(r.admin, { fundId: r.fundId, userId: r.user.id }, r.vehicle.id, settings))
}
