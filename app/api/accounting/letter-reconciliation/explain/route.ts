import { NextRequest } from 'next/server'
// lp_capital write under the LP letters switch (lib/access/route-domains.ts). A person explaining a
// break in the app applies it directly; from chat the same change is staged for approval.
import { outcomeResponse } from '@/lib/service-outcome'
import { resolveVehicle } from '@/lib/letter-reconciliation/http'
import { explainBreak } from '@/lib/letter-reconciliation/run'

//   POST { group, quarter_end, check_key, note } → keep the reason with the difference it explains

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const r = await resolveVehicle(req, true, body?.group)
  if ('error' in r) return r.error
  return outcomeResponse(await explainBreak(r.admin, { fundId: r.fundId, userId: r.user.id }, r.vehicle, {
    quarterEnd: body?.quarter_end, checkKey: body?.check_key, note: body?.note,
  }))
}
