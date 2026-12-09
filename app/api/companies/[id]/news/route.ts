import { NextRequest, NextResponse } from 'next/server'
import { listNews } from '@/lib/companies/news'
import { newsCaller } from '@/lib/companies/news-http'

// GET: a company's news, newest first (lib/companies/news.ts).
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const caller = await newsCaller()
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (caller.companyIds && !caller.companyIds.includes(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: company } = await (caller.admin as any).from('companies').select('id, holding_type, website, news_excluded')
    .eq('fund_id', caller.fundId).eq('id', id).maybeSingle()
  if (!company) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { data: settings } = await (caller.admin as any).from('fund_settings').select('company_news_enabled').eq('fund_id', caller.fundId).maybeSingle()
  const items = await listNews(caller.admin, caller.fundId, { companyIds: [id], limit: 50 })
  return NextResponse.json({
    enabled: !!settings?.company_news_enabled,
    website: company.website ?? null,
    excluded: !!company.news_excluded,
    items,
  })
}
