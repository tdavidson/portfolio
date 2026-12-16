import type { SupabaseClient } from '@supabase/supabase-js'
import { hasAccess, type AccessContext } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { loadReconciliationStatus } from '@/lib/statement-review/status'
import type { StatusIssue } from './status'

/**
 * The status page's one LP-capital warning: where checking the outside administrator's figures
 * stands for the latest quarter. The status itself is accounting; this issue is added only for a
 * caller who can open the Statement review page it links to. Shared by /api/accounting/status
 * and the entity_status tool, so the page and chat list the same issues.
 */
export async function adminReviewIssue(admin: SupabaseClient, access: AccessContext, fundId: string, group: string): Promise<StatusIssue | null> {
  if (!hasAccess(access, 'lp_capital', 'read', 'lp_tracking')) return null
  const recon = await loadReconciliationStatus(admin, fundId, { vehicle: group, visible: id => canSeeVehicle(access, id) })
  if ('error' in recon) return null
  const v = recon.vehicles[0]
  if (!v) return null
  const q = recon.label
  switch (v.state) {
    case 'missing':
      return { level: 'info', title: `${q}: the administrator's figures aren't in yet`, detail: 'Bring in the quarter from the administrator (a pull, a CSV or its PDFs) and run the statement review before LP reporting goes out.', href: '/funds/review', action: 'Bring in figures' }
    case 'figures_in':
      return { level: 'warning', title: `${q}: the administrator's figures aren't reviewed`, detail: 'They are saved but not checked against your books. Run the statement review.', href: '/funds/review', action: 'Run the review' }
    case 'open': {
      const n = (v.review?.openErrors ?? 0) + (v.review?.openWarnings ?? 0)
      return { level: 'warning', title: `${q}: ${n} administrator break${n === 1 ? '' : 's'} open`, detail: 'Explain, ask or accept each one, then sign off the review.', href: '/funds/review', action: 'Work the breaks' }
    }
    case 'ready':
      return { level: 'info', title: `${q}: the administrator review is ready to sign off`, detail: 'Nothing is open. Sign it off to freeze it before LP reporting goes out.', href: '/funds/review', action: 'Sign off' }
    default:
      return null
  }
}

/**
 * A status issue's link made absolute and pointed at this entity. The page's hrefs are relative to
 * the entity in view (`/funds/journal`), which outside the app means whichever entity the reader last
 * opened; `/funds/<id>/journal` opens this one. Links outside the entity's books are kept as they are.
 */
export function entityIssueLink(href: string | undefined, vehicleId: string | null, origin: string): string | null {
  if (!href) return null
  const m = vehicleId ? /^\/funds\/([a-z-]+)(.*)$/.exec(href) : null
  const path = m ? `/funds/${vehicleId}/${m[1]}${m[2]}` : href
  return `${origin}${path}`
}
