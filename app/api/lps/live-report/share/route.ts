import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { outcomeResponse } from '@/lib/service-outcome'
import { liveReportShares, setLiveReportShares } from '@/lib/lps/live-report-settings'

/**
 * Admin-only: which LPs can see the fund's LIVE report in their portal — the live-publish
 * replacement for freezing-and-sharing a snapshot. Same GET/POST contract as the snapshot share
 * route, so the shared LpSharePanel picker drives it unchanged.
 *
 *   GET  → { lp_investor_ids } currently published to.
 *   POST { lp_investor_ids: string[] } → set the list (upsert + prune), fund-scoped.
 */

async function ctx() {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return { error: writeCheck }
  if (writeCheck.role !== 'admin') return { error: NextResponse.json({ error: 'Admin access required' }, { status: 403 }) }
  return { admin, fundId: writeCheck.fundId as string }
}

export async function GET() {
  const c = await ctx()
  if ('error' in c) return c.error
  return outcomeResponse(await liveReportShares(c.admin, c.fundId), ids => ({ lp_investor_ids: ids }))
}

export async function POST(req: NextRequest) {
  const c = await ctx()
  if ('error' in c) return c.error
  const body = await req.json().catch(() => ({}))
  const requested: string[] = Array.isArray(body.lp_investor_ids)
    ? body.lp_investor_ids.filter((x: unknown): x is string => typeof x === 'string')
    : []
  return outcomeResponse(await setLiveReportShares(c.admin, c.fundId, requested), ids => ({ ok: true, lp_investor_ids: ids }))
}
