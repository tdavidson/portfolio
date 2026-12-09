import { NextRequest, NextResponse } from 'next/server'
import { dismissNews } from '@/lib/companies/news'
import { newsCaller } from '@/lib/companies/news-http'

// DELETE: dismiss a news item for everyone in the fund (it is kept, hidden).
export async function DELETE(_req: NextRequest, props: { params: Promise<{ itemId: string }> }) {
  const { itemId } = await props.params
  const caller = await newsCaller()
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const ok = await dismissNews(caller.admin, caller.fundId, itemId, caller.userId, caller.companyIds)
  if (!ok) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
