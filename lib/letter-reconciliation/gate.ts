// Where a letter's checks stand: the vehicle's latest reconciliation for the quarter, the figure set
// the letter was written from, and whether either is out of date. The brief and the draft report it
// (an open break or a stale set comes first in the review flags); marking final reads it, and in a
// vehicle that requires the checks, refuses while anything is wrong. In an advisory vehicle the same
// problems are reported and nothing is refused.

import type { SupabaseClient } from '@supabase/supabase-js'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { quarterEndDate } from '@/lib/lp-letters/brief'
import { loadLetterCheckSettings } from './settings'
import { latestReconciliation } from './run'
import { figureSetChanges, getFigureSet, latestFigureSet } from './figure-set'
import { figureChanges, type FigureChange } from './watermark'
import type { LetterCheckSettings } from './types'

export interface LetterChecks {
  mode: LetterCheckSettings['mode']
  quarterEnd: string
  vehicleId: string | null
  reconciliation: {
    id: string
    status: 'passed' | 'open'
    runAt: string
    open: { key: string; label: string; subject?: string; cause?: string }[]
    /** Written after the run, dated on or before the quarter end: the run no longer describes the books. */
    changesSince: FigureChange[]
  } | null
  figureSet: {
    id: string
    hash: string
    frozenAt: string
    changesSince: FigureChange[]
    /** The letter points to an older set than the quarter's latest. */
    superseded: boolean
  } | null
  /** The letter's latest verification (lib/letter-verification), when a letter was given. */
  verification: { id: string; status: 'passed' | 'failed'; failures: number; runAt: string; current: boolean } | null
  /** Each problem in a sentence, most important first. Empty when the checks are clean. */
  problems: string[]
}

export async function letterChecks(
  admin: SupabaseClient, fundId: string, letter: { vehicle: string; year: number; quarter: number; figureSetId?: string | null; letterId?: string | null; text?: string | null },
): Promise<LetterChecks> {
  const quarterEnd = quarterEndDate(letter.year, letter.quarter)
  const vehicleId = await vehicleIdByName(admin, fundId, letter.vehicle).catch(() => null)
  const base: LetterChecks = { mode: 'advisory', quarterEnd, vehicleId: vehicleId ?? null, reconciliation: null, figureSet: null, verification: null, problems: [] }
  // No vehicle to reconcile: nothing to report (an advisory default; there is nothing to require either).
  if (!vehicleId) return base
  const vehicle = { id: vehicleId, name: letter.vehicle }
  const [settings, run, latestSet, ownSet] = await Promise.all([
    loadLetterCheckSettings(admin, fundId, vehicleId),
    latestReconciliation(admin, fundId, vehicle, quarterEnd),
    latestFigureSet(admin, fundId, vehicleId, quarterEnd),
    letter.figureSetId ? getFigureSet(admin, fundId, letter.figureSetId) : Promise.resolve(null),
  ])
  const out: LetterChecks = { ...base, mode: settings.mode }
  const problems: string[] = []

  // A vehicle that doesn't run the checks (advisory, never reconciled for any quarter) gets no flag:
  // the checks report only for vehicles that use them or require them.
  if (settings.mode === 'advisory' && !run && !latestSet && !ownSet && !(await everReconciled(admin, fundId, vehicleId))) return out

  if (!run) {
    problems.push(`The figures for ${quarterEnd} have not been reconciled. Run the reconciliation (letter_reconciliation) before drafting.`)
  } else {
    const changesSince = await figureChanges(admin, fundId, vehicle, quarterEnd, run.runAt).catch(() => [])
    const open = run.checks.filter(c => c.status === 'open').map(c => ({ key: c.key, label: c.label, ...(c.subject ? { subject: c.subject } : {}), ...(c.cause ? { cause: c.cause } : {}) }))
    out.reconciliation = { id: run.id, status: run.status, runAt: run.runAt, open, changesSince }
    if (open.length) {
      problems.push(`Unreconciled: ${open.length} open ${open.length === 1 ? 'break' : 'breaks'} in the ${quarterEnd} reconciliation (${open.slice(0, 5).map(o => o.subject ?? o.label).join('; ')}${open.length > 5 ? '; …' : ''}). Fix or explain each one.`)
    }
    if (changesSince.length) {
      problems.push(`The reconciliation was run before later changes to the ${quarterEnd} figures (${changesSince.slice(0, 3).map(c => c.label).join('; ')}). Run it again.`)
    }
  }

  const set = ownSet ?? latestSet
  if (!set) {
    if (run && run.status === 'passed') problems.push('No figure set is frozen for the quarter. Run the reconciliation again to freeze one.')
    else if (run) problems.push('No figure set is frozen for the quarter: one is frozen once the reconciliation passes or every break is explained.')
  } else {
    const changesSince = await figureSetChanges(admin, fundId, vehicle, set)
    const superseded = !!ownSet && !!latestSet && latestSet.id !== ownSet.id
    out.figureSet = { id: set.id, hash: set.hash, frozenAt: set.frozenAt, changesSince, superseded }
    if (changesSince.length) {
      problems.unshift(`The figure set is stale: ${changesSince.slice(0, 3).map(c => c.label).join('; ')}${changesSince.length > 3 ? ` and ${changesSince.length - 3} more` : ''} ${changesSince.length === 1 ? 'was' : 'were'} recorded after it was frozen on ${set.frozenAt.slice(0, 10)}. Reconcile again to refreeze it, then re-check the letter.`)
    } else if (superseded) {
      problems.unshift(`This draft was written from an older figure set; the quarter's figures were frozen again on ${latestSet!.frozenAt.slice(0, 10)}. Re-check the letter against the new set.`)
    }
  }
  // The letter's own text: its latest verification, and whether it checked the text saved now.
  if (letter.letterId) {
    const { latestVerification, letterTextHash } = await import('@/lib/letter-verification/store')
    const v = await latestVerification(admin, fundId, letter.letterId).catch(() => null)
    const current = !!v && v.textHash === letterTextHash(letter.text ?? '')
    out.verification = v ? { id: v.id, status: v.status, failures: v.summary.failures, runAt: v.runAt, current } : null
    if (settings.mode === 'required') {
      if (!v) problems.push('The letter has not been verified. Run lp_letter_verify on it.')
      else if (!current) problems.push('The letter changed after it was last verified. Run lp_letter_verify again.')
      else if (v.status === 'failed') problems.push(`Verification failed: ${v.summary.failures} ${v.summary.failures === 1 ? 'failure' : 'failures'} in the letter's text. Fix them and verify again.`)
    } else if (v && current && v.status === 'failed') {
      problems.push(`Verification failed: ${v.summary.failures} ${v.summary.failures === 1 ? 'failure' : 'failures'} in the letter's text (lp_letter_verify lists them).`)
    }
  }
  out.problems = problems
  return out
}

async function everReconciled(admin: SupabaseClient, fundId: string, vehicleId: string): Promise<boolean> {
  const { data, error } = await (admin as any).from('letter_reconciliations').select('id')
    .eq('fund_id', fundId).eq('vehicle_id', vehicleId).limit(1)
  // Unreadable (before the migration): treat as never run, so nothing is flagged.
  return !error && (data?.length ?? 0) > 0
}

/** The refusal for marking final, or null. Only a vehicle that requires the checks refuses. */
export function finalRefusal(checks: LetterChecks): string | null {
  if (checks.mode !== 'required' || !checks.problems.length) return null
  return `This vehicle requires reconciled figures before a letter is final. ${checks.problems.join(' ')}`
}
