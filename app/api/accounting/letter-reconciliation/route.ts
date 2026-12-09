import { NextRequest, NextResponse } from 'next/server'
// lp_capital domain under the LP letters switch (lib/access/route-domains.ts). A run reads the books
// and changes none of them, so the POST is read level too, like statement review's.
import { outcomeResponse } from '@/lib/service-outcome'
import { resolveVehicle } from '@/lib/letter-reconciliation/http'
import { checkQuarterEnd, latestReconciliation, runReconciliation } from '@/lib/letter-reconciliation/run'
import { figureSetChanges, latestFigureSet } from '@/lib/letter-reconciliation/figure-set'
import { figureChanges } from '@/lib/letter-reconciliation/watermark'
import { loadLetterCheckSettings } from '@/lib/letter-reconciliation/settings'

// The reconciliation behind a vehicle's quarterly LP letter (lib/letter-reconciliation).
//
//   GET  ?group=…&quarter_end=YYYY-MM-DD   → { reconciliation, changesSinceRun, figureSet, settings }
//   POST { group, quarter_end, outside_ledgers?, administrator? }
//                                          → run the eight checks and keep the run; freezes the figures once nothing is open

export async function GET(req: NextRequest) {
  const r = await resolveVehicle(req, false, req.nextUrl.searchParams.get('group'))
  if ('error' in r) return r.error
  const quarterEnd = req.nextUrl.searchParams.get('quarter_end') ?? ''
  const bad = checkQuarterEnd(quarterEnd)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })
  const [run, set, settings] = await Promise.all([
    latestReconciliation(r.admin, r.fundId, r.vehicle, quarterEnd),
    latestFigureSet(r.admin, r.fundId, r.vehicle.id, quarterEnd),
    loadLetterCheckSettings(r.admin, r.fundId, r.vehicle.id),
  ])
  const [changesSinceRun, setChanges] = await Promise.all([
    run ? figureChanges(r.admin, r.fundId, r.vehicle, quarterEnd, run.runAt).catch(() => []) : Promise.resolve([]),
    set ? figureSetChanges(r.admin, r.fundId, r.vehicle, set) : Promise.resolve([]),
  ])
  return NextResponse.json({
    reconciliation: run,
    changesSinceRun,
    figureSet: set ? { id: set.id, hash: set.hash, frozenAt: set.frozenAt, changesSince: setChanges, figures: set.figures } : null,
    settings,
  })
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const r = await resolveVehicle(req, false, body?.group)
  if ('error' in r) return r.error
  const quarterEnd = typeof body?.quarter_end === 'string' ? body.quarter_end : ''
  const bad = checkQuarterEnd(quarterEnd)
  if (bad) return NextResponse.json({ error: bad }, { status: 400 })
  return outcomeResponse(await runReconciliation(r.admin, { fundId: r.fundId, userId: r.user.id }, r.vehicle, {
    quarterEnd,
    outsideLedgers: Array.isArray(body?.outside_ledgers) ? body.outside_ledgers : undefined,
    administrator: body?.administrator ?? null,
    pullAdministrator: body?.pull_administrator !== false,
  }))
}
