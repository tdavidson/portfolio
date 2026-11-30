// The management company's screen and its intercompany register, shared by api/manco/overview,
// api/manco/intercompany and the manco tools (lib/agent/manco-tools.ts), so both doors return and
// post the same thing. The caller has already resolved `group` as a management company it may see.

import type { SupabaseClient } from '@supabase/supabase-js'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { loadMancoOverview } from '@/lib/accounting/manco-overview'
import { listVehiclesWithId } from '@/lib/accounting/load'
import {
  INTERCOMPANY_KINDS, intercompanyBalances, listIntercompanyCharges, postIntercompanyCharge, settleIntercompanyCharge,
  type IntercompanyKind,
} from '@/lib/accounting/intercompany'
import { done, fail, type Outcome } from '@/lib/service-outcome'

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

/** ISO date for a Date, in UTC — the ledger stores plain dates and this must not shift by a day. */
function iso(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * DEFAULT WINDOW: the trailing eight quarters, ending today. Two years is the shortest window in
 * which a quarterly cycle reads as a cycle. It ends today rather than at the last closed period
 * because this is an operating view.
 */
export function resolveMancoWindow(start: string | null | undefined, end: string | null | undefined): { start: string; end: string } {
  const endDate = isDate(end) ? end : iso(new Date())
  if (isDate(start)) {
    // An inverted window would produce no quarters; treat it as the two the other way round.
    return start <= endDate ? { start, end: endDate } : { start: endDate, end: start }
  }
  const d = new Date(`${endDate}T00:00:00Z`)
  d.setUTCMonth(d.getUTCMonth() - 23)
  d.setUTCDate(1)
  return { start: iso(d), end: endDate }
}

/** Cash, the quarterly cycle, expenses, intercompany balances and the charge register, in one payload. */
export async function loadMancoDashboard(admin: SupabaseClient, fundId: string, group: string, start?: string | null, end?: string | null) {
  const window = resolveMancoWindow(start, end)
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  const [overview, balances, charges] = await Promise.all([
    loadMancoOverview(admin, fundId, group, window),
    intercompanyBalances(admin, fundId, group),
    vehicleId ? listIntercompanyCharges(admin, fundId, vehicleId) : Promise.resolve([]),
  ])
  return {
    ...overview,
    vehicleId,
    window,
    intercompany: {
      balances,
      charges: charges.map(c => ({
        id: c.id,
        kind: c.kind,
        chargeDate: c.charge_date,
        amount: Number(c.amount),
        memo: c.memo,
        status: c.status,
        settledDate: c.settled_date,
        // Which way round the charge runs, from THIS vehicle's point of view.
        direction: c.to_vehicle_id === vehicleId ? 'receivable' : 'payable',
        counterpartyVehicleId: c.to_vehicle_id === vehicleId ? c.from_vehicle_id : c.to_vehicle_id,
      })),
    },
  }
}

/** The charge register, balances and the vehicles this manco can bill. */
export async function loadIntercompanyRegister(admin: SupabaseClient, fundId: string, group: string): Promise<Outcome<any>> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  if (!vehicleId) return fail(400, `Unknown vehicle "${group}".`)
  const [charges, balances, vehicles] = await Promise.all([
    listIntercompanyCharges(admin, fundId, vehicleId),
    intercompanyBalances(admin, fundId, group),
    listVehiclesWithId(admin, fundId),
  ])
  // `listVehiclesWithId` excludes management companies: a manco bills the funds, and a
  // manco-to-manco charge is entered as a journal entry on both sides.
  return done({ vehicleId, charges, balances, counterparties: vehicles.filter(v => v.id && v.id !== vehicleId) })
}

/**
 * Record a charge and post BOTH sides. `direction` is from the management company's point of view:
 * 'receivable' means the manco bills the counterparty (a management fee), 'payable' the reverse.
 * Body: { kind, chargeDate, amount, counterpartyVehicleId, direction, memo? }
 */
export async function recordIntercompanyCharge(admin: SupabaseClient, fundId: string, userId: string, group: string, body: any): Promise<Outcome<{ ok: true; id: string }>> {
  const mancoId = await vehicleIdByName(admin, fundId, group)
  if (!mancoId) return fail(400, `Unknown vehicle "${group}".`)
  const kind = body?.kind as IntercompanyKind
  if (!INTERCOMPANY_KINDS.includes(kind)) return fail(400, `kind must be one of ${INTERCOMPANY_KINDS.join(', ')}`)
  if (!isDate(body?.chargeDate)) return fail(400, 'chargeDate must be YYYY-MM-DD')
  const amount = Number(body?.amount)
  if (!Number.isFinite(amount) || amount <= 0) return fail(400, 'amount must be a positive number')
  const direction = body?.direction === 'payable' ? 'payable' : 'receivable'

  // SCOPED TO THE FUND, like every id that arrives in a request body. Without this a charge could
  // name another tenant's vehicle and create a chart account on their books.
  const counterpartyId = String(body?.counterpartyVehicleId ?? '')
  const { data: counterparty } = await admin
    .from('fund_vehicles' as any)
    .select('id, name')
    .eq('fund_id', fundId).eq('id', counterpartyId).maybeSingle()
  if (!counterparty) return fail(400, 'That counterparty is not a vehicle in this fund.')

  const manco = { vehicleId: mancoId, name: group }
  const other = { vehicleId: (counterparty as any).id as string, name: (counterparty as any).name as string }
  const res = await postIntercompanyCharge(admin, {
    fundId,
    userId,
    kind,
    chargeDate: body.chargeDate,
    amount,
    memo: typeof body?.memo === 'string' && body.memo.trim() ? body.memo.trim() : null,
    payee: direction === 'receivable' ? manco : other,
    payer: direction === 'receivable' ? other : manco,
  })
  if ('error' in res) return fail(400, res.error)
  return done({ ok: true as const, id: res.id })
}

/** Settle an accrued charge. Body: { id, settledDate }. Only a charge this manco is a side of. */
export async function settleMancoCharge(admin: SupabaseClient, fundId: string, userId: string, group: string, body: any): Promise<Outcome<{ ok: true }>> {
  const mancoId = await vehicleIdByName(admin, fundId, group)
  if (!mancoId) return fail(400, `Unknown vehicle "${group}".`)
  const id = String(body?.id ?? '')
  if (!id) return fail(400, 'id is required')
  if (!isDate(body?.settledDate)) return fail(400, 'settledDate must be YYYY-MM-DD')
  const { data: charge } = await admin.from('intercompany_transactions' as any)
    .select('from_vehicle_id, to_vehicle_id').eq('fund_id', fundId).eq('id', id).maybeSingle()
  if (!charge || ((charge as any).from_vehicle_id !== mancoId && (charge as any).to_vehicle_id !== mancoId)) return fail(400, 'Charge not found')
  const res = await settleIntercompanyCharge(admin, fundId, userId, id, body.settledDate)
  if ('error' in res) return fail(400, res.error)
  return done({ ok: true as const })
}
