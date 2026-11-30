// Administrator reviews not yet signed off for the last quarter-end (lib/statement-review/status.ts):
// each vehicle with an outside administrator whose package for the quarter isn't reviewed and
// signed off, reminded from two weeks before its LP reporting is due (45 days after the
// quarter-end when its profile gives no deadline), then on the day, then weekly.

import { crossedThresholds, stateFor } from '../thresholds'
import type { ReminderItem } from '../types'
import type { ReconState } from '@/lib/statement-review/status'

export interface AdminReviewDue {
  vehicleId: string
  vehicle: string
  quarterEnd: string
  label: string
  state: Exclude<ReconState, 'not_expected' | 'signed_off'>
  openErrors: number
  openWarnings: number
  dueDate: string
}

export interface AdminReviewData {
  reviews: AdminReviewDue[]
}

const WHAT: Record<AdminReviewDue['state'], string> = {
  missing: "administrator's figures not in yet",
  figures_in: 'figures in, not yet reviewed',
  open: 'breaks still open',
  ready: 'ready to sign off',
}

/** The default deadline when a vehicle's profile sets none: 45 days after the quarter-end. */
export function defaultReviewDue(quarterEnd: string): string {
  const d = new Date(`${quarterEnd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 45)
  return d.toISOString().slice(0, 10)
}

export function adminReviewReminders(data: AdminReviewData, today: string): ReminderItem[] {
  return data.reviews.map(r => {
    const open = r.state === 'open' ? ` (${r.openErrors} error${r.openErrors === 1 ? '' : 's'}, ${r.openWarnings} warning${r.openWarnings === 1 ? '' : 's'})` : ''
    return {
      source: 'admin_review' as const,
      keys: crossedThresholds(r.dueDate, today, [14]).map(t => `arv:${r.vehicleId}:${r.quarterEnd}:${t}`),
      title: `${r.label} administrator review — ${r.vehicle}: ${WHAT[r.state]}${open}`,
      detail: 'Check the administrator against your books on the Statement review page before LP reporting goes out.',
      dueDate: r.dueDate,
      state: stateFor(r.dueDate, today),
      href: `/funds/${r.vehicleId}/review`,
    }
  })
}
