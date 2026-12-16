import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { vehicleIdByName } from './vehicle-id'

// An entity's capital-call settings that aren't part of the books: the wire instructions printed on
// its call notices, and the LPA's call notice period every drafted notice is checked against
// (lib/accounting/capital-call-check.ts). Shared by /api/accounting/vehicle-settings and the
// entity_call_settings and set_entity_call_settings tools. Changing the notice period is admin-only,
// like the other LPA terms (lib/access/admin-only.ts); the wire instructions are not.

export interface VehicleCallSettings {
  wireInstructions: string
  callNoticeDays: number | null
  callNoticeBasis: 'calendar' | 'business' | null
}

export async function loadVehicleCallSettings(admin: SupabaseClient, fundId: string, group: string): Promise<VehicleCallSettings> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  const q = (cols: string) => (admin as any)
    .from('vehicle_accounting_settings')
    .select(cols)
    .eq('fund_id', fundId).eq('vehicle_id', vehicleId)
    .maybeSingle()
  let res = await q('wire_instructions, call_notice_days, call_notice_basis')
  // Before the notice-period columns are pushed, the wire instructions still answer.
  if (res.error) res = await q('wire_instructions')
  const data = res.data as any
  return {
    wireInstructions: data?.wire_instructions ?? '',
    callNoticeDays: data?.call_notice_days ?? null,
    callNoticeBasis: data?.call_notice_basis ?? null,
  }
}

export interface CallSettingsPatch {
  wireInstructions?: unknown
  callNoticeDays?: unknown
  callNoticeBasis?: unknown
}

export async function saveVehicleCallSettings(
  admin: SupabaseClient, fundId: string, group: string, patch: CallSettingsPatch,
): Promise<Outcome<{ ok: true }>> {
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  if (!vehicleId) return fail(400, `Unknown vehicle "${group}".`)

  const row: Record<string, unknown> = { fund_id: fundId, vehicle_id: vehicleId, updated_at: new Date().toISOString() }
  if (patch.wireInstructions !== undefined) {
    if (typeof patch.wireInstructions !== 'string') return fail(400, 'wireInstructions must be a string')
    row.wire_instructions = patch.wireInstructions.trim() || null
  }
  if (patch.callNoticeDays !== undefined) {
    const d = patch.callNoticeDays
    if (d !== null && !(Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 365)) return fail(400, 'callNoticeDays must be a whole number of days, 0 to 365, or null')
    row.call_notice_days = d
  }
  if (patch.callNoticeBasis !== undefined) {
    if (patch.callNoticeBasis !== null && patch.callNoticeBasis !== 'calendar' && patch.callNoticeBasis !== 'business') {
      return fail(400, "callNoticeBasis must be 'calendar' or 'business'")
    }
    row.call_notice_basis = patch.callNoticeBasis
  }
  if (Object.keys(row).length === 3) return fail(400, 'Send wireInstructions, callNoticeDays or callNoticeBasis')

  // Upsert: a vehicle that has never had accounting settings has no row yet.
  const { error } = await (admin as any).from('vehicle_accounting_settings').upsert(row, { onConflict: 'fund_id,vehicle_id' })
  if (error) return dbFail(error, 'accounting-vehicle-settings')
  return done({ ok: true as const })
}
