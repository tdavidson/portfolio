// Where every vehicle stands on checking its administrator for one quarter-end: are the
// administrator's figures in, has the package been reviewed, how many breaks are still open, and
// has the review been signed off. One read across admin_pulls, statement_reviews and each
// vehicle's reporting profile, so "have we checked every administrator for Q3?" has one answer in
// the app (Funds → Reconciliation), over MCP (reconciliation_status), on the Status page and in
// the quarter-end tools.

import type { SupabaseClient } from '@supabase/supabase-js'
import { listFirmEntities, type FirmEntityScope } from '@/lib/accounting/firm-entities'
import { recentQuarterEnds } from '@/lib/accounting/close-grid'
import { quarterLabel } from '@/lib/accounting/attention'
import { EMPTY_PROFILE, loadVehicleProfiles, lpReportingDueDate } from '@/lib/vehicle-profile'
import { MANCO_KIND } from '@/lib/vehicle-kinds'
import type { Finding } from './types'

/**
 * not_expected: no administrator on the vehicle and nothing reviewed, so nothing to check.
 * missing: an administrator, but no figures or review for the quarter yet.
 * figures_in: the administrator's figures are saved, not yet reviewed.
 * open: reviewed, with errors or warnings still open.
 * ready: reviewed, nothing open, not yet signed off.
 * signed_off: reviewed and signed off.
 */
export type ReconState = 'not_expected' | 'missing' | 'figures_in' | 'open' | 'ready' | 'signed_off'

export interface VehicleReconStatus {
  vehicleId: string
  vehicle: string
  /** The administrator named on the vehicle's reporting profile. */
  administrator: string | null
  /** Whether the vehicle reports its own books or the administrator's figures. */
  recordSource: 'books' | 'admin'
  state: ReconState
  /** The administrator figures saved for the quarter-end, if any. */
  pull: { id: string; savedAt: string | null } | null
  /** The quarter's current review (its latest run), if any. */
  review: {
    id: string
    runAt: string
    input: string
    openErrors: number
    openWarnings: number
    /** Findings still open at any severity. */
    open: number
    signedOffAt: string | null
  } | null
  lpReportingDue: string | null
  daysUntilLpReporting: number | null
  /** The vehicle's Statement review page. */
  link: string
}

export interface ReconciliationStatus {
  quarterEnd: string
  label: string
  /** The quarter-ends this can answer for, oldest first. */
  available: string[]
  vehicles: VehicleReconStatus[]
  /** Counts across the vehicles that have an administrator to check. */
  summary: { expected: number; signedOff: number; ready: number; open: number; figuresIn: number; missing: number }
}

const DAY = 86_400_000
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY)

/** An administrator named on the profile, other than the fund itself. */
export function hasOutsideAdministrator(name: string | null | undefined): boolean {
  if (!name) return false
  const n = name.trim().toLowerCase()
  return n !== '' && n !== 'in-house' && n !== 'in house' && n !== 'none' && n !== 'self-administered'
}

/** The state from what is saved. Pure, so the tests pin it. */
export function reconState(args: {
  expected: boolean
  pull: boolean
  review: { open: { error: number; warning: number }; signedOff: boolean } | null
}): ReconState {
  const r = args.review
  if (r) {
    if (r.signedOff) return 'signed_off'
    return r.open.error + r.open.warning > 0 ? 'open' : 'ready'
  }
  if (args.pull) return 'figures_in'
  return args.expected ? 'missing' : 'not_expected'
}

/** Open findings by severity. */
export function openCounts(findings: Finding[]): { error: number; warning: number; info: number } {
  const out = { error: 0, warning: 0, info: 0 }
  for (const f of findings) if (f.status === 'open') out[f.severity]++
  return out
}

export async function loadReconciliationStatus(
  admin: SupabaseClient,
  fundId: string,
  opts: Pick<FirmEntityScope, 'visible'> & { quarterEnd?: string; vehicle?: string },
  today = new Date(),
): Promise<ReconciliationStatus | { error: string }> {
  const available = recentQuarterEnds(today)
  const quarterEnd = opts.quarterEnd ?? available[available.length - 1]
  if (!/^\d{4}-\d{2}-\d{2}$/.test(quarterEnd)) return { error: 'quarter_end must be a date, YYYY-MM-DD.' }

  // Management companies keep no LP capital, so they have no administrator package to check.
  const entities = (await listFirmEntities(admin, fundId, { includeManco: false, visible: opts.visible }))
    .filter(e => e.kind !== MANCO_KIND)
  const wanted = opts.vehicle?.trim().toLowerCase()
  const rows = wanted ? entities.filter(e => e.name.toLowerCase() === wanted) : entities
  if (wanted && rows.length === 0) return { error: `No vehicle named "${opts.vehicle}" that you can see.` }
  const empty = { expected: 0, signedOff: 0, ready: 0, open: 0, figuresIn: 0, missing: 0 }
  if (rows.length === 0) return { quarterEnd, label: quarterLabel(quarterEnd), available, vehicles: [], summary: empty }
  const ids = rows.map(r => r.id)

  const [profiles, sourceRes, pullRes, reviewRes, everRes] = await Promise.all([
    loadVehicleProfiles(admin, fundId, ids),
    (admin as any).from('fund_vehicles').select('id, record_source').eq('fund_id', fundId).in('id', ids),
    (admin as any).from('admin_pulls').select('id, vehicle_id, saved_at')
      .eq('fund_id', fundId).in('vehicle_id', ids).eq('as_of', quarterEnd).eq('status', 'saved')
      .order('saved_at', { ascending: false }),
    (admin as any).from('statement_reviews').select('id, vehicle_id, run_at, input, findings, signed_off_at')
      .eq('fund_id', fundId).in('vehicle_id', ids).eq('period_end', quarterEnd)
      .order('run_at', { ascending: false }),
    // A vehicle anyone has ever reviewed is one the fund checks, whatever its profile says.
    (admin as any).from('statement_reviews').select('vehicle_id').eq('fund_id', fundId).in('vehicle_id', ids).limit(1000),
  ])
  // A database without admin reporting or statement review has nothing saved: every read is optional.
  const recordSource = new Map<string, string>(((sourceRes.error ? [] : sourceRes.data) as any[] ?? []).map(r => [r.id, r.record_source]))
  const pullBy = new Map<string, any>()
  for (const p of ((pullRes.error ? [] : pullRes.data) as any[]) ?? []) if (!pullBy.has(p.vehicle_id)) pullBy.set(p.vehicle_id, p)
  const reviewBy = new Map<string, any>()
  for (const r of ((reviewRes.error ? [] : reviewRes.data) as any[]) ?? []) if (!reviewBy.has(r.vehicle_id)) reviewBy.set(r.vehicle_id, r)
  const everReviewed = new Set(((everRes.error ? [] : everRes.data) as any[] ?? []).map(r => r.vehicle_id as string))

  const todayIso = today.toISOString().slice(0, 10)
  const vehicles = rows.map((row): VehicleReconStatus => {
    const profile = profiles.get(row.id) ?? EMPTY_PROFILE
    const source = recordSource.get(row.id) === 'admin' ? 'admin' : 'books'
    const expected = source === 'admin' || hasOutsideAdministrator(profile.administrator) || everReviewed.has(row.id)
    const pull = pullBy.get(row.id)
    const review = reviewBy.get(row.id)
    const counts = review ? openCounts(Array.isArray(review.findings) ? review.findings : []) : null
    const due = lpReportingDueDate(profile, quarterEnd)
    return {
      vehicleId: row.id,
      vehicle: row.name,
      administrator: profile.administrator,
      recordSource: source,
      state: reconState({ expected, pull: !!pull, review: review ? { open: counts!, signedOff: !!review.signed_off_at } : null }),
      pull: pull ? { id: pull.id, savedAt: pull.saved_at ?? null } : null,
      review: review ? {
        id: review.id, runAt: review.run_at, input: review.input,
        openErrors: counts!.error, openWarnings: counts!.warning, open: counts!.error + counts!.warning + counts!.info,
        signedOffAt: review.signed_off_at ?? null,
      } : null,
      lpReportingDue: due,
      daysUntilLpReporting: due ? daysBetween(todayIso, due) : null,
      link: `/funds/${row.id}/review`,
    }
  })
  const summary = { ...empty }
  for (const v of vehicles) {
    if (v.state === 'not_expected') continue
    summary.expected++
    if (v.state === 'signed_off') summary.signedOff++
    else if (v.state === 'ready') summary.ready++
    else if (v.state === 'open') summary.open++
    else if (v.state === 'figures_in') summary.figuresIn++
    else if (v.state === 'missing') summary.missing++
  }
  return { quarterEnd, label: quarterLabel(quarterEnd), available, vehicles, summary }
}
