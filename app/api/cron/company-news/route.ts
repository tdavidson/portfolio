import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { runCompanyNews, type FundNewsRun } from '@/lib/companies/news'
import { cronAuthDenial } from '@/lib/security/cron-auth'

export const maxDuration = 300

/**
 * Company news (lib/companies/news.ts) for every fund that turned it on. Started by /api/cron/tick
 * only when some fund has. Each company is looked at no more than once a week, a bounded number per
 * fund per run, and the fund's monthly token cap for the feature stops it.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied

  const admin = createAdminClient()
  const deadline = Date.now() + 240_000
  const { data: funds } = await (admin as any)
    .from('fund_settings')
    .select('fund_id')
    .eq('company_news_enabled', true) as { data: { fund_id: string }[] | null }

  const results: (FundNewsRun & { error?: string })[] = []
  for (const { fund_id } of funds ?? []) {
    if (Date.now() > deadline) break
    try {
      results.push(await runCompanyNews(admin, fund_id, { deadline }))
    } catch (err) {
      results.push({ fundId: fund_id, checked: 0, stored: 0, error: err instanceof Error ? err.message : 'failed' })
    }
  }
  return NextResponse.json({ ok: true, results })
}
