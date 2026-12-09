// Company news: what a portfolio company announced between its own updates, found on the web by the
// fund's own AI provider and kept with its source. Off by default (fund_settings.company_news_enabled).
//
// The daily tick starts the company-news worker only when a fund has the switch on. Each run takes
// the followed companies (a website, not left out) whose news is oldest, each at most once a week
// and a bounded number per fund, and asks for dated items since the last check. Items without a
// source address, or dated outside the window, are dropped; the rest are stored once per address.
// The fund's monthly token cap for the feature stops the run.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getFeatureProvider } from '@/lib/ai/feature-provider'
import { logAIUsage } from '@/lib/ai/usage'
import { extractJsonObject } from '@/lib/memo-agent/parse-ai-json'
import { NEWS_TOPICS, type NewsItem, type NewsTopic } from './news-format'

export * from './news-format'

/** Each company is looked at no more than once in this many days. */
export const RECHECK_DAYS = 7
/** A first check looks back this far. */
export const FIRST_LOOKBACK_DAYS = 45
/** Companies per fund per run: the run must fit one function's time. */
export const COMPANIES_PER_RUN = 12

const day = (d: Date) => d.toISOString().slice(0, 10)
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000)

// ---------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------

/** The host of a website, for the prompt and to spot the company's own pages. */
export function websiteHost(website: string): string | null {
  try {
    const u = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`)
    return u.hostname.replace(/^www\./i, '').toLowerCase() || null
  } catch {
    return null
  }
}

/** Normalise a source address so the same article found twice is stored once. */
export function normaliseUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    u.hash = ''
    for (const k of Array.from(u.searchParams.keys())) if (/^(utm_|fbclid$|gclid$|mc_|ref$)/i.test(k)) u.searchParams.delete(k)
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '')
    return u.toString()
  } catch {
    return null
  }
}

/**
 * The model's answer, as items worth keeping: each with a source address, a title, and a date in
 * the window (or no date, kept only when the source was among the searched citations).
 */
export function parseNewsItems(
  text: string,
  opts: { since: string; today: string; citations?: { url: string }[] },
): Omit<NewsItem, 'id' | 'companyId' | 'foundAt'>[] {
  let parsed: { items?: unknown } | null = null
  try { parsed = extractJsonObject(text) as { items?: unknown } | null } catch { return [] }
  const raw = Array.isArray(parsed?.items) ? (parsed!.items as any[]) : []
  const cited = new Set((opts.citations ?? []).map(c => normaliseUrl(c.url)).filter(Boolean) as string[])
  const out: Omit<NewsItem, 'id' | 'companyId' | 'foundAt'>[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const url = typeof r.url === 'string' ? normaliseUrl(r.url) : null
    const title = typeof r.title === 'string' ? r.title.trim().slice(0, 300) : ''
    if (!url || !title || seen.has(url)) continue
    const date = typeof r.published_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.published_on) ? r.published_on : null
    if (date && (date < opts.since || date > opts.today)) continue
    if (!date && !cited.has(url)) continue
    const topic = (NEWS_TOPICS as readonly string[]).includes(r.topic) ? (r.topic as NewsTopic) : 'other'
    const imp = Number(r.importance)
    seen.add(url)
    out.push({
      title,
      summary: typeof r.summary === 'string' && r.summary.trim() ? r.summary.trim().slice(0, 500) : null,
      url,
      publisher: typeof r.publisher === 'string' && r.publisher.trim() ? r.publisher.trim().slice(0, 120) : null,
      publishedOn: date,
      topic,
      importance: imp === 1 || imp === 3 ? imp : 2,
    })
  }
  return out
}

/** "This week": one line per company, the most important item first, then the newest. */
export function weeklyHighlights<T extends Pick<NewsItem, 'companyId' | 'importance' | 'publishedOn' | 'foundAt'>>(items: T[]): T[] {
  const best = new Map<string, T>()
  const rank = (i: T) => [-i.importance, -(Date.parse(i.publishedOn ?? i.foundAt) || 0)] as const
  for (const i of items) {
    const b = best.get(i.companyId)
    if (!b) { best.set(i.companyId, i); continue }
    const [a1, a2] = rank(i), [b1, b2] = rank(b)
    if (a1 < b1 || (a1 === b1 && a2 < b2)) best.set(i.companyId, i)
  }
  return Array.from(best.values()).sort((a, b) => b.importance - a.importance || (b.publishedOn ?? b.foundAt).localeCompare(a.publishedOn ?? a.foundAt))
}

export function mapNewsRow(r: any, companyName?: string): NewsItem {
  return {
    id: r.id, companyId: r.company_id, ...(companyName ? { company: companyName } : {}),
    title: r.title, summary: r.summary ?? null, url: r.url, publisher: r.publisher ?? null,
    publishedOn: r.published_on ?? null, topic: r.topic, importance: r.importance, foundAt: r.found_at,
  }
}

const SYSTEM_PROMPT =
  'You track news about venture-backed private companies for their investors. Use web search to find what the company ' +
  'itself or reputable outlets published in the window: funding, product launches, notable customers, partnerships, ' +
  'leadership changes, hiring or layoffs, awards, and anything that looks like risk (lawsuits, outages, security incidents, ' +
  'shutdown, regulatory action). Only items about THIS company, not a different company with a similar name. Every item ' +
  'needs the address of the page it came from. Never invent an item, a date or an address; an empty list is a fine answer. ' +
  'Return JSON only.'

export function newsPrompt(c: { name: string; website: string; since: string; today: string; known: string[] }): string {
  return `Find news about this company published between ${c.since} and ${c.today}.

<company type="reference-only">
Name: ${c.name}
Website: ${c.website}
</company>
${c.known.length ? `\nAlready recorded (skip these addresses):\n${c.known.slice(0, 30).map(u => `- ${u}`).join('\n')}\n` : ''}
Return:
{
  "items": [
    {
      "title": "<headline, as published>",
      "summary": "<one sentence on what happened and why an investor would care>",
      "url": "<the page's address>",
      "publisher": "<site or outlet>",
      "published_on": "<YYYY-MM-DD>",
      "topic": "<funding | product | customers | partnership | leadership | hiring | recognition | risk | other>",
      "importance": <1 minor, 2 notable, 3 material to the investment>
    }
  ]
}`
}

// ---------------------------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------------------------

type Admin = SupabaseClient

/** Tokens the feature used this calendar month (UTC). */
export async function monthTokens(admin: Admin, fundId: string, now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  const { data } = await (admin as any).from('ai_usage_logs').select('input_tokens, output_tokens')
    .eq('fund_id', fundId).eq('feature', 'company_news').gte('created_at', start)
  return ((data as any[]) ?? []).reduce((a, r) => a + Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0), 0)
}

export interface FundNewsRun { fundId: string; checked: number; stored: number; stopped?: string }

/** One fund's run: the companies due, until the cap, the per-run count or the deadline. */
export async function runCompanyNews(admin: Admin, fundId: string, opts: { deadline: number; now?: Date }): Promise<FundNewsRun> {
  const db = admin as any
  const now = opts.now ?? new Date()
  const out: FundNewsRun = { fundId, checked: 0, stored: 0 }
  const { data: settings } = await db.from('fund_settings').select('company_news_enabled, company_news_monthly_token_cap').eq('fund_id', fundId).maybeSingle()
  if (!settings?.company_news_enabled) return { ...out, stopped: 'off' }
  const cap = settings.company_news_monthly_token_cap == null ? null : Number(settings.company_news_monthly_token_cap)

  const { provider, providerType, model } = await getFeatureProvider(admin, fundId, 'portfolio')
  // Without web search the model would answer from memory, which is the thing to avoid here.
  if (providerType !== 'anthropic') return { ...out, stopped: 'needs a provider with web search (Anthropic)' }

  const due = addDays(now, -RECHECK_DAYS).toISOString()
  const { data: companies } = await db.from('companies')
    .select('id, name, website, news_checked_at')
    .eq('fund_id', fundId).eq('holding_type', 'company').eq('status', 'active').eq('news_excluded', false).not('website', 'is', null)
    .or(`news_checked_at.is.null,news_checked_at.lt.${due}`)
    .order('news_checked_at', { ascending: true, nullsFirst: true })
    .limit(COMPANIES_PER_RUN)

  let used = cap === null ? 0 : await monthTokens(admin, fundId, now)
  for (const c of (companies as any[]) ?? []) {
    if (Date.now() > opts.deadline) { out.stopped = 'time'; break }
    if (cap !== null && used >= cap) { out.stopped = 'monthly token cap'; break }
    if (!websiteHost(c.website)) {
      await db.from('companies').update({ news_checked_at: now.toISOString() }).eq('id', c.id)
      continue
    }
    const since = c.news_checked_at ? day(addDays(new Date(c.news_checked_at), -3)) : day(addDays(now, -FIRST_LOOKBACK_DAYS))
    const today = day(now)
    const { data: known } = await db.from('company_news_items').select('url').eq('company_id', c.id)
      .order('found_at', { ascending: false }).limit(30)
    try {
      const res = await provider.createMessage({
        model,
        maxTokens: 2000,
        system: SYSTEM_PROMPT,
        content: newsPrompt({ name: c.name, website: c.website, since, today, known: ((known as any[]) ?? []).map(k => k.url) }),
        enableWebSearch: true,
        webSearchMaxUses: 4,
      })
      logAIUsage(admin, { fundId, provider: providerType, model, feature: 'company_news', usage: res.usage, webSearches: res.webSearchCount ?? 0 })
      used += (res.usage?.inputTokens ?? 0) + (res.usage?.outputTokens ?? 0)
      const items = parseNewsItems(res.text, { since, today, citations: res.webSearchCitations })
      if (items.length) {
        const { data: inserted } = await db.from('company_news_items').upsert(items.map(i => ({
          fund_id: fundId, company_id: c.id, title: i.title, summary: i.summary, url: i.url, publisher: i.publisher,
          published_on: i.publishedOn, topic: i.topic, importance: i.importance,
        })), { onConflict: 'company_id,url', ignoreDuplicates: true }).select('id')
        out.stored += ((inserted as any[]) ?? []).length
      }
    } catch (e) {
      console.error('[company-news]', fundId, e instanceof Error ? e.message : e)
    }
    await db.from('companies').update({ news_checked_at: now.toISOString() }).eq('id', c.id)
    out.checked++
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/**
 * News for the given companies (already checked visible to the caller), newest first, without
 * dismissed items unless asked.
 */
export async function listNews(admin: Admin, fundId: string, opts: {
  companyIds: string[]; since?: string; limit?: number; includeDismissed?: boolean; names?: Map<string, string>
}): Promise<NewsItem[]> {
  if (opts.companyIds.length === 0) return []
  const out: NewsItem[] = []
  for (let i = 0; i < opts.companyIds.length; i += 200) {
    let q = (admin as any).from('company_news_items')
      .select('id, company_id, title, summary, url, publisher, published_on, topic, importance, found_at, dismissed_at')
      .eq('fund_id', fundId).in('company_id', opts.companyIds.slice(i, i + 200))
    if (!opts.includeDismissed) q = q.is('dismissed_at', null)
    if (opts.since) q = q.or(`published_on.gte.${opts.since},and(published_on.is.null,found_at.gte.${opts.since})`)
    const { data, error } = await q.order('published_on', { ascending: false, nullsFirst: false }).limit(opts.limit ?? 200)
    if (error) throw new Error(`News could not be read: ${error.message}`)
    out.push(...((data as any[]) ?? []).map(r => mapNewsRow(r, opts.names?.get(r.company_id))))
  }
  return out
    .sort((a, b) => (b.publishedOn ?? b.foundAt).localeCompare(a.publishedOn ?? a.foundAt))
    .slice(0, opts.limit ?? 200)
}

export async function dismissNews(admin: Admin, fundId: string, itemId: string, userId: string | null, companyIds: string[] | null): Promise<boolean> {
  const db = admin as any
  const { data: item } = await db.from('company_news_items').select('id, company_id').eq('fund_id', fundId).eq('id', itemId).maybeSingle()
  if (!item || (companyIds && !companyIds.includes(item.company_id))) return false
  const { error } = await db.from('company_news_items').update({ dismissed_at: new Date().toISOString(), dismissed_by: userId }).eq('id', itemId)
  return !error
}
