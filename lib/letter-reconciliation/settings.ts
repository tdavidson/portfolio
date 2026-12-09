// A vehicle's letter-check setting: advisory (the checks flag, nothing blocks: the default) or
// required (marking a letter final is refused while a break is open, the figure set is out of date
// or the letter's verification failed), and the tolerance its amount checks use.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, dbFail, fail, type Outcome } from '@/lib/service-outcome'
import { DEFAULT_LETTER_CHECK_SETTINGS, type LetterCheckSettings } from './types'

export async function loadLetterCheckSettings(admin: SupabaseClient, fundId: string, vehicleId: string): Promise<LetterCheckSettings> {
  const { data, error } = await (admin as any).from('letter_check_settings')
    .select('mode, tolerance').eq('fund_id', fundId).eq('vehicle_id', vehicleId).maybeSingle()
  // Before the migration, or with no row: the default.
  if (error || !data) return { ...DEFAULT_LETTER_CHECK_SETTINGS }
  return {
    mode: data.mode === 'required' ? 'required' : 'advisory',
    tolerance: Number.isFinite(Number(data.tolerance)) ? Math.max(0, Number(data.tolerance)) : DEFAULT_LETTER_CHECK_SETTINGS.tolerance,
  }
}

/** The setting as a caller gives it, over the current one. Pure. */
export function cleanLetterCheckSettings(input: any, current: LetterCheckSettings): LetterCheckSettings | string {
  if (!input || typeof input !== 'object') return 'settings are required'
  const out = { ...current }
  if (input.mode !== undefined) {
    if (input.mode !== 'advisory' && input.mode !== 'required') return 'mode must be advisory or required'
    out.mode = input.mode
  }
  if (input.tolerance !== undefined) {
    const t = Number(input.tolerance)
    if (!Number.isFinite(t) || t < 0) return 'tolerance must be an amount, zero or more'
    out.tolerance = Math.round(t * 100) / 100
  }
  return out
}

export async function saveLetterCheckSettings(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, vehicleId: string, input: unknown,
): Promise<Outcome<LetterCheckSettings>> {
  const current = await loadLetterCheckSettings(admin, ctx.fundId, vehicleId)
  const next = cleanLetterCheckSettings(input, current)
  if (typeof next === 'string') return fail(400, next)
  const { error } = await (admin as any).from('letter_check_settings').upsert({
    fund_id: ctx.fundId, vehicle_id: vehicleId, mode: next.mode, tolerance: next.tolerance,
    updated_by: ctx.userId, updated_at: new Date().toISOString(),
  }, { onConflict: 'fund_id,vehicle_id' })
  if (error) return dbFail(error, 'letter-check-settings')
  return done(next)
}
