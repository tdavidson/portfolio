// The portfolio sections of a member's digest (lib/digest/content.ts), across the companies that
// member can see, since a given time (a day for the daily digest, a week for the weekly one): new
// company updates with their headline figures, the largest KPI moves, unusual values waiting in
// Review, the team's notes and company news. Rendering and sending live in render.ts and send.ts.

import type { SupabaseClient } from '@supabase/supabase-js'
import { hasAccess, loadAccessContext, type AccessContext } from '@/lib/access/effective'
import { entityScopeFor } from '@/lib/access/entity-scope'
import { noteVisible } from '@/lib/notes/entity'

type Admin = SupabaseClient

export interface DigestUpdate { companyId: string; company: string; subject: string | null; receivedAt: string; figures: string[] }
export interface DigestMove { companyId: string; company: string; metric: string; from: number; to: number; period: string; previousPeriod: string; changePct: number }
export interface DigestReview { companyId: string; company: string; metric: string | null; reason: string | null }
export interface DigestNote { company: string | null; author: string; text: string; createdAt: string }
export interface DigestNews { companyId: string; company: string; title: string; url: string; topic: string }

export interface DigestContent {
  since: string
  updates: DigestUpdate[]
  moves: DigestMove[]
  reviews: DigestReview[]
  notes: DigestNote[]
  news: DigestNews[]
}

export const MAX_ROWS = { updates: 15, moves: 8, reviews: 10, notes: 10, news: 10 }

export function isEmptyDigest(d: DigestContent): boolean {
  return !d.updates.length && !d.moves.length && !d.reviews.length && !d.notes.length && !d.news.length
}

// ---------------------------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------------------------

type ValueRow = { company_id: string; metric_id: string; period_label: string; period_year: number; period_quarter: number | null; period_month: number | null; value_number: number | null; created_at: string }

const periodOrder = (v: Pick<ValueRow, 'period_year' | 'period_quarter' | 'period_month'>) =>
  v.period_year * 100 + (v.period_month ?? (v.period_quarter ? v.period_quarter * 3 : 12))

/**
 * The largest KPI moves: for each value recorded since `since`, the change from the same metric's
 * previous period. Only numbers, only where the previous value is not zero.
 */
export function largestMoves(
  values: ValueRow[],
  since: string,
  names: { company: Map<string, string>; metric: Map<string, string> },
  limit = MAX_ROWS.moves,
): DigestMove[] {
  const byMetric = new Map<string, ValueRow[]>()
  for (const v of values) {
    if (v.value_number == null) continue
    const list = byMetric.get(v.metric_id) ?? []
    list.push(v)
    byMetric.set(v.metric_id, list)
  }
  const moves: DigestMove[] = []
  for (const list of Array.from(byMetric.values())) {
    list.sort((a, b) => periodOrder(a) - periodOrder(b))
    for (let i = 1; i < list.length; i++) {
      const cur = list[i], prev = list[i - 1]
      if (cur.created_at < since || periodOrder(cur) === periodOrder(prev)) continue
      const from = Number(prev.value_number), to = Number(cur.value_number)
      if (!Number.isFinite(from) || !Number.isFinite(to) || from === 0) continue
      moves.push({
        companyId: cur.company_id,
        company: names.company.get(cur.company_id) ?? 'Company',
        metric: names.metric.get(cur.metric_id) ?? 'Metric',
        from, to, period: cur.period_label, previousPeriod: prev.period_label,
        changePct: ((to - from) / Math.abs(from)) * 100,
      })
    }
  }
  return moves.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).slice(0, limit)
}

const num = (n: number) => Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toLocaleString('en-US', { maximumFractionDigits: 2 })

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

const NIL = '00000000-0000-0000-0000-000000000000'

/** One member's digest content, limited to what their access and entities let them see. */
export async function loadDigest(
  admin: Admin,
  member: { fundId: string; userId: string; role: string },
  now = new Date(),
  opts: { since?: string; access?: AccessContext } = {},
): Promise<DigestContent | null> {
  const db = admin as any
  const access = opts.access ?? await loadAccessContext(admin, member.fundId, member.userId, member.role)
  if (!hasAccess(access, 'portfolio', 'read')) return null
  const scope = await entityScopeFor(admin, access)
  const since = opts.since ?? new Date(now.getTime() - 7 * 86_400_000).toISOString()

  let cq = db.from('companies').select('id, name').eq('fund_id', member.fundId).eq('holding_type', 'company').eq('status', 'active')
  if (scope.companyIds) cq = cq.in('id', scope.companyIds.length ? scope.companyIds : [NIL])
  const { data: companyRows } = await cq
  const companyNames = new Map<string, string>(((companyRows as any[]) ?? []).map(c => [c.id, c.name]))
  const ids = Array.from(companyNames.keys())
  const content: DigestContent = { since: since.slice(0, 10), updates: [], moves: [], reviews: [], notes: [], news: [] }
  if (ids.length === 0) return content

  // Company updates received this week, and the figures extracted from them.
  const { data: emails } = await db.from('inbound_emails').select('id, company_id, subject, received_at')
    .eq('fund_id', member.fundId).in('company_id', ids).gte('received_at', since).eq('processing_status', 'success')
    .order('received_at', { ascending: false }).limit(MAX_ROWS.updates)
  const emailRows = (emails as any[]) ?? []

  // Values recorded this week, with each metric's history to compare against.
  const { data: recent } = await db.from('metric_values').select('metric_id, source_email_id')
    .eq('fund_id', member.fundId).in('company_id', ids).gte('created_at', since).limit(2000)
  const metricIds = Array.from(new Set(((recent as any[]) ?? []).map(r => r.metric_id as string)))
  let history: ValueRow[] = []
  const metricNames = new Map<string, string>()
  if (metricIds.length) {
    const [{ data: h }, { data: defs }] = await Promise.all([
      db.from('metric_values').select('company_id, metric_id, period_label, period_year, period_quarter, period_month, value_number, created_at, source_email_id')
        .eq('fund_id', member.fundId).in('metric_id', metricIds.slice(0, 500)),
      db.from('metrics').select('id, name').eq('fund_id', member.fundId).in('id', metricIds.slice(0, 500)),
    ])
    history = (h as any[]) ?? []
    for (const d of (defs as any[]) ?? []) metricNames.set(d.id, d.name)
  }
  content.moves = largestMoves(history, since, { company: companyNames, metric: metricNames })
  content.updates = emailRows.map(e => ({
    companyId: e.company_id, company: companyNames.get(e.company_id) ?? 'Company', subject: e.subject ?? null, receivedAt: e.received_at,
    figures: history.filter(v => (v as any).source_email_id === e.id && v.value_number != null).slice(0, 3)
      .map(v => `${metricNames.get(v.metric_id) ?? 'Metric'} ${num(Number(v.value_number))}`),
  }))

  // Unusual values still waiting (the issue type exists once the unusual-value checks are in).
  try {
    const { data: reviews } = await db.from('parsing_reviews').select('company_id, extracted_value, context_snippet, metric_id')
      .eq('fund_id', member.fundId).eq('issue_type', 'unusual_value').is('resolution', null).in('company_id', ids).limit(MAX_ROWS.reviews)
    content.reviews = ((reviews as any[]) ?? []).map(r => ({
      companyId: r.company_id, company: companyNames.get(r.company_id) ?? 'Company',
      metric: r.metric_id ? (metricNames.get(r.metric_id) ?? null) : null, reason: r.context_snippet ?? null,
    }))
  } catch { /* table or column not there yet */ }

  // The team's notes this week that this member can read, not their own.
  const { data: notes } = await db.from('company_notes').select('company_id, vehicle_id, user_id, content, created_at')
    .eq('fund_id', member.fundId).gte('created_at', since).neq('user_id', member.userId)
    .order('created_at', { ascending: false }).limit(50)
  const visibleNotes = ((notes as any[]) ?? []).filter(n => noteVisible(n, scope)).slice(0, MAX_ROWS.notes)
  if (visibleNotes.length) {
    const { data: authors } = await db.from('fund_members').select('user_id, display_name').eq('fund_id', member.fundId)
      .in('user_id', Array.from(new Set(visibleNotes.map(n => n.user_id))))
    const authorName = new Map(((authors as any[]) ?? []).map(a => [a.user_id, a.display_name ?? 'A teammate']))
    content.notes = visibleNotes.map(n => ({
      company: n.company_id ? (companyNames.get(n.company_id) ?? null) : null,
      author: authorName.get(n.user_id) ?? 'A teammate', text: String(n.content ?? ''), createdAt: n.created_at,
    }))
  }

  // Company news found this week (only stored when the fund has it on).
  try {
    const { data: news } = await db.from('company_news_items').select('company_id, title, url, topic, importance')
      .eq('fund_id', member.fundId).in('company_id', ids).is('dismissed_at', null).gte('found_at', since)
      .order('importance', { ascending: false }).limit(MAX_ROWS.news)
    content.news = ((news as any[]) ?? []).map(n => ({ companyId: n.company_id, company: companyNames.get(n.company_id) ?? 'Company', title: n.title, url: n.url, topic: n.topic }))
  } catch { /* news not set up */ }

  return content
}
