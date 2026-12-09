// Handlers for company news (news-tools-manifest.ts).

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { entityScopeFor } from '@/lib/access/entity-scope'
import { listNews, weeklyHighlights } from '@/lib/companies/news'
import { resolveCompany } from './portfolio-tools'

export const NEWS_HANDLERS: Record<string, AgentToolHandler> = {
  company_news: async (ctx: AgentToolContext, input: any) => {
    const db = ctx.admin as any
    const { data: settings } = await db.from('fund_settings').select('company_news_enabled').eq('fund_id', ctx.fundId).maybeSingle()
    if (!settings?.company_news_enabled) {
      return { enabled: false, items: [], note: 'Company news is off for this fund. An admin turns it on in Settings → Portfolio → Company news, or with setup_fund (companyNewsEnabled).' }
    }
    const limit = Math.min(200, Math.max(1, Number(input?.limit ?? 50) || 50))
    const one = typeof input?.company === 'string' && input.company.trim()
    const days = Math.min(365, Math.max(1, Number(input?.days ?? (one ? 90 : 7)) || 7))
    const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
    let names: Map<string, string>
    if (one) {
      const c = await resolveCompany(ctx.admin, ctx.fundId, input.company.trim(), ctx.access)
      names = new Map([[c.id, c.name]])
    } else {
      const scope = await entityScopeFor(ctx.admin, ctx.access)
      let q = db.from('companies').select('id, name').eq('fund_id', ctx.fundId).eq('holding_type', 'company').eq('status', 'active')
      if (scope.companyIds) q = q.in('id', scope.companyIds.length ? scope.companyIds : ['00000000-0000-0000-0000-000000000000'])
      const { data } = await q
      names = new Map(((data as any[]) ?? []).map(c => [c.id as string, c.name as string]))
    }
    let items = await listNews(ctx.admin, ctx.fundId, { companyIds: Array.from(names.keys()), since, names, limit: 200 })
    if (typeof input?.topic === 'string') items = items.filter(i => i.topic === input.topic)
    return {
      enabled: true,
      since,
      count: items.length,
      items: items.slice(0, limit),
      ...(one ? {} : { highlights: weeklyHighlights(items).slice(0, 25) }),
    }
  },
}
