import type { SupabaseClient } from '@supabase/supabase-js'
import { expireTag } from '@/lib/cache/tags'
import { hasAccess, type AccessContext } from '@/lib/access/effective'
import { visibleCompanyIds } from '@/lib/access/scope'
import { isFundReviewType, scopeFundReviews } from '@/lib/portfolio/fof-review-types'
import { dbFail, done, fail, type Outcome } from '@/lib/service-outcome'

// Approve or dismiss every open review on one inbound email at once: the email page's Approve all
// and Dismiss all. Shared by POST /api/emails/[id]/reviews and the resolve_email_reviews tool.
//
// Only the reviews the caller may see are touched (about one of their companies, and fund-holding
// proposals only with the investments feature), as the Review page lists them. A fund-holding
// proposal is approved by writing the register, one at a time with its entity (resolve_review), so
// approve-all leaves it open; dismiss-all resolves it only for a caller with investments write. The
// email is marked done once nothing on it is open, counted across everyone's reviews.

export type EmailReviewAction = 'approve_all' | 'dismiss_all'

/**
 * `reader` is the web route's own (RLS) client: there RLS decides which reviews the caller sees, as
 * it always has. Without one (a tool call), the same cut is made from the access context.
 */
export async function resolveEmailReviews(
  admin: SupabaseClient,
  who: { fundId: string; access: AccessContext; reader?: SupabaseClient },
  emailId: string, action: string,
): Promise<Outcome<{ ok: true; resolved: number; leftOpen: number }>> {
  if (action !== 'dismiss_all' && action !== 'approve_all') return fail(400, 'Invalid action')
  const { fundId, access, reader } = who
  const resolution = action === 'approve_all' ? 'accepted' as const : 'rejected' as const

  const { data: emailCheck } = await (admin as any).from('inbound_emails').select('fund_id').eq('id', emailId).maybeSingle()
  if (!emailCheck || emailCheck.fund_id !== fundId) return fail(404, 'Not found')

  let rows: { id: string; issue_type: string }[]
  if (reader) {
    const { data: reviews, error } = await (reader as any)
      .from('parsing_reviews')
      .select('id, fund_id, issue_type')
      .eq('email_id', emailId)
      .is('resolution', null)
    if (error) return dbFail(error, 'emails-id-reviews')
    rows = (reviews as { id: string; issue_type: string }[] | null) ?? []
  } else {
    const visible = await visibleCompanyIds(admin, access)
    if (visible !== null && visible.length === 0) return done({ ok: true as const, resolved: 0, leftOpen: 0 })
    let q = (admin as any)
      .from('parsing_reviews')
      .select('id, fund_id, issue_type, company_id, vehicle_id')
      .eq('email_id', emailId)
      .eq('fund_id', fundId)
      .is('resolution', null)
    if (visible !== null) q = q.in('company_id', visible)
    const { data: reviews, error } = await q
    if (error) return dbFail(error, 'emails-id-reviews')
    const fundReadable = hasAccess(access, 'portfolio', 'read', 'investments')
    rows = scopeFundReviews(((reviews as any[]) ?? []), access)
      .filter(r => fundReadable || !isFundReviewType(r.issue_type)) as { id: string; issue_type: string }[]
  }
  const fundWritable = hasAccess(access, 'portfolio', 'write', 'investments')
  const skip = (r: { issue_type: string }) => isFundReviewType(r.issue_type) && (action === 'approve_all' || !fundWritable)
  const leftOpen = rows.filter(skip).length
  const bulk = rows.filter(r => !skip(r))

  if (bulk.length > 0) {
    const reviewIds = bulk.map(r => r.id)
    const { error: updateError } = await (admin as any)
      .from('parsing_reviews')
      .update({ resolution, resolved_at: new Date().toISOString() })
      .in('id', reviewIds)
      .eq('fund_id', fundId)
    if (updateError) return dbFail(updateError, 'emails-id-reviews')

    const { data: settings } = await (admin as any).from('fund_settings').select('retain_resolved_reviews').eq('fund_id', fundId).maybeSingle()
    if (settings && !settings.retain_resolved_reviews) {
      const { error: deleteError } = await (admin as any).from('parsing_reviews').delete().in('id', reviewIds).eq('fund_id', fundId)
      // The reviews are resolved; only the clean-up of resolved rows failed.
      if (deleteError) console.error('[emails-id-reviews] could not remove resolved reviews:', deleteError.message)
    }
  }

  // Counted over every review on the email, so one the caller cannot see still holds it in review.
  const { count: unresolved, error: countError } = await (admin as any)
    .from('parsing_reviews')
    .select('id', { count: 'exact', head: true })
    .eq('email_id', emailId)
    .eq('fund_id', fundId)
    .is('resolution', null)
  if (countError) return dbFail(countError, 'emails-id-reviews')
  if (unresolved === 0) {
    await (admin as any)
      .from('inbound_emails')
      .update({ processing_status: 'success', processing_error: null })
      .eq('id', emailId)
      .eq('fund_id', fundId)
      .in('processing_status', ['needs_review', 'processing', 'failed', 'not_processed'])
  }

  expireTag('review-badge')
  return done({ ok: true as const, resolved: bulk.length, leftOpen })
}
