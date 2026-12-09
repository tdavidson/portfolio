import { NextRequest, NextResponse } from 'next/server'
import { listNews, weeklyHighlights } from '@/lib/companies/news'
import { newsCaller, visibleCompanyNames } from '@/lib/companies/news-http'

// GET ?days=7: news across the companies the caller can see, and one highlight per company.
export async function GET(req: NextRequest) {
  const caller = await newsCaller()
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: settings } = await (caller.admin as any).from('fund_settings').select('company_news_enabled').eq('fund_id', caller.fundId).maybeSingle()
  if (!settings?.company_news_enabled) return NextResponse.json({ enabled: false, items: [], highlights: [] })
  const days = Math.min(90, Math.max(1, Number(req.nextUrl.searchParams.get('days') ?? 7) || 7))
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
  const names = await visibleCompanyNames(caller.admin, caller.fundId, caller.companyIds)
  const items = await listNews(caller.admin, caller.fundId, { companyIds: Array.from(names.keys()), since, names, limit: 200 })
  return NextResponse.json({ enabled: true, since, items, highlights: weeklyHighlights(items) })
}
