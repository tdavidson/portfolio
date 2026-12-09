// The frozen figure set behind a quarter's letters: once a vehicle's reconciliation passes (or every
// break is explained), the figures a letter may use are written down with their as-of dates and
// sources, and hashed. Every draft points to one set; the brief reads its figures from the set, not
// from live reads, so the letter, the review and the verification all use the same numbers.
//
// A set goes stale when anything dated on or before the quarter end is written after it was frozen
// (watermark.ts): a draft on a stale set is flagged, and in a vehicle that requires the checks it
// cannot be marked final until the set is frozen again.

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { done, dbFail, type Outcome } from '@/lib/service-outcome'
import type { Figure } from '@/lib/lp-letters/brief'
import { figureChanges, type FigureChange } from './watermark'
import type { HoldingKind, ValuationStatus } from './types'

export interface SetFigure<T = number | null> { value: T; as_of: string; source: string }

export interface FigureSetVehicle {
  committed: SetFigure
  pct_called: SetFigure
  contributions_itd: SetFigure
  distributions_itd: SetFigure
  investments_cost: SetFigure
  investments_value: SetFigure
  cash: SetFigure
  nav: SetFigure
}

export interface FigureSetHolding {
  company_id: string
  name: string
  kind: HoldingKind
  commitment: number | null
  paid_in_itd: number
  calls_quarter: number
  distributions_quarter: number
  distributions_itd: number
  /** Fair value at the quarter end. A fund interest's is its value at the mark plus cash flows to the quarter end. */
  value: number
  cost: number
  mark_date: string | null
  valuation_status: ValuationStatus
  multiple: number | null
  as_of: string
  source: string
}

export interface FigureSetContents {
  quarter_end: string
  vehicle: FigureSetVehicle
  holdings: FigureSetHolding[]
  /** The brief's own figures at the moment of freezing: what lp_letter_brief returns while the set stands. */
  brief?: { fund_figures: Figure[]; companies: { company_id: string; figures: Figure[] }[] } | null
}

export interface FigureSet {
  id: string
  vehicleId: string
  quarterEnd: string
  reconciliationId: string | null
  figures: FigureSetContents
  hash: string
  frozenAt: string
  frozenBy: string | null
}

/** JSON with keys sorted, so the same figures always hash the same. */
export function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`
  if (x && typeof x === 'object') {
    return `{${Object.keys(x as object).sort().filter(k => (x as any)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical((x as any)[k])}`).join(',')}}`
  }
  return JSON.stringify(x ?? null)
}

export function hashFigures(figures: FigureSetContents): string {
  return createHash('sha256').update(canonical(figures)).digest('hex')
}

const toSet = (row: any): FigureSet => ({
  id: row.id, vehicleId: row.vehicle_id, quarterEnd: String(row.quarter_end), reconciliationId: row.reconciliation_id ?? null,
  figures: row.figures, hash: row.content_hash, frozenAt: row.frozen_at, frozenBy: row.frozen_by ?? null,
})

export async function latestFigureSet(admin: SupabaseClient, fundId: string, vehicleId: string, quarterEnd: string): Promise<FigureSet | null> {
  const { data, error } = await (admin as any).from('letter_figure_sets').select('*')
    .eq('fund_id', fundId).eq('vehicle_id', vehicleId).eq('quarter_end', quarterEnd)
    .order('frozen_at', { ascending: false }).limit(1)
  if (error || !data?.[0]) return null
  return toSet(data[0])
}

export async function getFigureSet(admin: SupabaseClient, fundId: string, id: string): Promise<FigureSet | null> {
  const { data, error } = await (admin as any).from('letter_figure_sets').select('*').eq('fund_id', fundId).eq('id', id).maybeSingle()
  if (error || !data) return null
  return toSet(data)
}

/** What changed since the set was frozen; empty when it still stands. */
export async function figureSetChanges(
  admin: SupabaseClient, fundId: string, vehicle: { id: string; name: string }, set: Pick<FigureSet, 'quarterEnd' | 'frozenAt'>,
): Promise<FigureChange[]> {
  return figureChanges(admin, fundId, vehicle, set.quarterEnd, set.frozenAt).catch(() => [])
}

/**
 * Freeze the quarter's figures. The brief's own figures are read live at this moment (the loader is
 * passed in, so this module stays free of the letter code's imports) and kept with the set.
 */
export async function freezeFigureSet(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, vehicle: { id: string; name: string }, quarterEnd: string,
  input: { reconciliationId: string | null; watermark: string | null; vehicle: FigureSetVehicle; holdings: FigureSetHolding[] },
): Promise<Outcome<{ id: string; hash: string; frozenAt: string }>> {
  let brief: FigureSetContents['brief'] = null
  try {
    const { liveBriefFigures } = await import('@/lib/lp-letters/draft-from-brief')
    brief = await liveBriefFigures(admin, ctx.fundId, vehicle.name, quarterEnd)
  } catch (e) {
    console.error('[letter-figure-set] brief figures', (e as Error).message)
  }
  const figures: FigureSetContents = { quarter_end: quarterEnd, vehicle: input.vehicle, holdings: input.holdings, brief }
  const hash = hashFigures(figures)
  // The same figures frozen again keep the set they already have, unless it has gone stale since:
  // a later change that left the figures equal still needs a set frozen after it.
  const current = await latestFigureSet(admin, ctx.fundId, vehicle.id, quarterEnd)
  if (current && current.hash === hash && !(await figureSetChanges(admin, ctx.fundId, vehicle, current)).length) {
    return done({ id: current.id, hash, frozenAt: current.frozenAt })
  }
  const { data, error } = await (admin as any).from('letter_figure_sets').insert({
    fund_id: ctx.fundId, vehicle_id: vehicle.id, quarter_end: quarterEnd, reconciliation_id: input.reconciliationId,
    figures, content_hash: hash, watermark: input.watermark, frozen_by: ctx.userId,
  }).select('id, frozen_at').single()
  if (error) return dbFail(error, 'letter-figure-set')
  return done({ id: data.id, hash, frozenAt: data.frozen_at })
}
