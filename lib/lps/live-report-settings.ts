// Who sees the fund's LIVE report in their portal, and the live report cards' header and footer.
// Shared by api/lps/live-report/share, api/lps/live-settings and the MCP tools
// lp_live_report_sharing, lp_share_live_report and lp_live_report_settings
// (lib/agent/lp-relations-tools.ts).

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, dbFail, type Outcome } from '@/lib/service-outcome'

const NO_ID = '00000000-0000-0000-0000-000000000000'

/** The investors the live report is published to. */
export async function liveReportShares(admin: SupabaseClient, fundId: string): Promise<Outcome<string[]>> {
  const { data, error } = await (admin as any).from('lp_live_report_shares').select('lp_investor_id').eq('fund_id', fundId)
  if (error) return dbFail(error, 'live-report-share')
  return done(((data as any[]) ?? []).map(r => r.lp_investor_id as string))
}

/**
 * Set the investors the live report is published to: the list replaces the current one (upsert and
 * prune). Ids that are not this fund's investors are dropped. Returns the list as saved.
 */
export async function setLiveReportShares(admin: SupabaseClient, fundId: string, requested: string[]): Promise<Outcome<string[]>> {
  const db = admin as any
  const { data: validRows } = await db
    .from('lp_investors').select('id').eq('fund_id', fundId)
    .in('id', requested.length ? requested : [NO_ID])
  const valid = new Set(((validRows as any[]) ?? []).map(r => r.id as string))
  const target = requested.filter(id => valid.has(id))

  const { data: current } = await db.from('lp_live_report_shares').select('lp_investor_id').eq('fund_id', fundId)
  const currentIds = new Set(((current as any[]) ?? []).map(r => r.lp_investor_id as string))
  const toRemove = Array.from(currentIds).filter(id => !target.includes(id))
  const toAdd = target.filter(id => !currentIds.has(id))

  if (toRemove.length) {
    await db.from('lp_live_report_shares').delete().eq('fund_id', fundId).in('lp_investor_id', toRemove)
  }
  if (toAdd.length) {
    const { error } = await db.from('lp_live_report_shares').insert(toAdd.map(lp_investor_id => ({ fund_id: fundId, lp_investor_id })))
    if (error) return dbFail(error, 'live-report-share')
  }
  return done(target)
}

/** The live report cards' header (description) and footer. */
export async function liveReportSettings(admin: SupabaseClient, fundId: string) {
  const { data } = await (admin as any)
    .from('fund_settings').select('lp_report_description, lp_report_footer').eq('fund_id', fundId).maybeSingle()
  return {
    description: ((data as any)?.lp_report_description as string | null) ?? '',
    footer: ((data as any)?.lp_report_footer as string | null) ?? '',
  }
}

/** Save the header and/or footer; a field left out is kept, an empty one cleared. */
export async function saveLiveReportSettings(
  admin: SupabaseClient,
  fundId: string,
  input: { description?: unknown; footer?: unknown },
): Promise<Outcome<{ ok: true }>> {
  const patch: Record<string, any> = {}
  if ('description' in input) patch.lp_report_description = String(input.description ?? '').slice(0, 5000) || null
  if ('footer' in input) patch.lp_report_footer = String(input.footer ?? '').slice(0, 5000) || null
  if (Object.keys(patch).length === 0) return done({ ok: true as const })
  const { error } = await (admin as any).from('fund_settings').update(patch).eq('fund_id', fundId)
  if (error) return dbFail(error, 'lp-live-settings')
  return done({ ok: true as const })
}
