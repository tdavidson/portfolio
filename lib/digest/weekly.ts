// The weekly digest: a Monday email to each member who opts in (Settings → Notifications), covering
// the last seven days across the companies that member can see: new company updates with their
// headline figures, the largest KPI moves, unusual values waiting in Review, the team's notes and
// company news. A member with nothing to report gets no email. Sent through the fund's system email
// provider; started by the daily tick on Mondays only when someone has opted in.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getOutboundConfig, sendOutboundEmail } from '@/lib/email'
import { hasAccess, loadAccessContext } from '@/lib/access/effective'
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

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const num = (n: number) => Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n.toLocaleString('en-US', { maximumFractionDigits: 2 })
const pct = (p: number) => `${p > 0 ? '+' : p < 0 ? '−' : ''}${Math.abs(p).toFixed(0)}%`

export function digestSubject(fundName: string, d: DigestContent): string {
  const parts = [
    d.updates.length ? `${d.updates.length} update${d.updates.length === 1 ? '' : 's'}` : null,
    d.reviews.length ? `${d.reviews.length} to review` : null,
    d.news.length ? `${d.news.length} news` : null,
  ].filter(Boolean)
  return `${fundName}: your week${parts.length ? ` (${parts.join(', ')})` : ''}`
}

export function digestHtml(d: DigestContent, meta: { fundName: string; siteUrl: string }): string {
  const link = (path: string, text: string) => meta.siteUrl ? `<a href="${esc(meta.siteUrl + path)}" style="color:#2563eb;">${esc(text)}</a>` : esc(text)
  const section = (title: string, body: string) => `<h2 style="font-size:15px;margin:20px 0 6px;">${esc(title)}</h2>${body}`
  const list = (items: string[]) => `<ul style="margin:0;padding-left:18px;">${items.map(i => `<li style="margin:0 0 4px;">${i}</li>`).join('')}</ul>`
  const out: string[] = []
  if (d.updates.length) out.push(section('New company updates', list(d.updates.map(u =>
    `${link(`/companies/${u.companyId}`, u.company)}${u.subject ? `: ${esc(u.subject)}` : ''}${u.figures.length ? `<br><span style="color:#555;">${u.figures.map(esc).join(' · ')}</span>` : ''}`))))
  if (d.moves.length) out.push(section('Largest KPI moves', list(d.moves.map(m =>
    `${link(`/companies/${m.companyId}`, m.company)}, ${esc(m.metric)}: ${num(m.from)} → ${num(m.to)} (<strong>${pct(m.changePct)}</strong>, ${esc(m.previousPeriod)} to ${esc(m.period)})`))))
  if (d.reviews.length) out.push(section('Unusual values waiting in Review', list(d.reviews.map(r =>
    `${esc(r.company)}${r.metric ? `, ${esc(r.metric)}` : ''}${r.reason ? `: ${esc(r.reason)}` : ''}`)) + `<p style="margin:6px 0 0;">${link('/review', 'Open Review')}</p>`))
  if (d.notes.length) out.push(section('Notes from the team', list(d.notes.map(n =>
    `<strong>${esc(n.author)}</strong>${n.company ? ` on ${esc(n.company)}` : ''}: ${esc(n.text.length > 240 ? `${n.text.slice(0, 240)}…` : n.text)}`))))
  if (d.news.length) out.push(section('Company news', list(d.news.map(n =>
    `${esc(n.company)}: <a href="${esc(n.url)}" style="color:#2563eb;">${esc(n.title)}</a>`))))
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;font-size:14px;line-height:1.45;color:#111;">
  <p style="margin:0 0 4px;font-size:16px;"><strong>${esc(meta.fundName)}</strong>: the week since ${esc(d.since)}</p>
  ${out.join('\n')}
  <p style="margin:24px 0 0;color:#888;font-size:12px;">You asked for this weekly digest. ${link('/settings', 'Turn it off in Settings')}.</p>
</div>`
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

const NIL = '00000000-0000-0000-0000-000000000000'

/** One member's digest content, limited to what their access and entities let them see. */
export async function loadDigest(admin: Admin, member: { fundId: string; userId: string; role: string }, now = new Date()): Promise<DigestContent | null> {
  const db = admin as any
  const access = await loadAccessContext(admin, member.fundId, member.userId, member.role)
  if (!hasAccess(access, 'portfolio', 'read')) return null
  const scope = await entityScopeFor(admin, access)
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString()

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

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

export interface DigestRunResult { sent: number; skipped: number; failed: number }

/** Every opted-in member not yet sent today's digest. */
export async function sendWeeklyDigests(admin: Admin, opts: { now?: Date; deadline?: number } = {}): Promise<DigestRunResult> {
  const db = admin as any
  const now = opts.now ?? new Date()
  const today = now.toISOString().slice(0, 10)
  const out: DigestRunResult = { sent: 0, skipped: 0, failed: 0 }
  const { data: prefs } = await db.from('note_notification_preferences').select('user_id, fund_id, last_digest_sent_on').eq('weekly_digest', true)
  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || process.env.NEXT_PUBLIC_BASE_URL || '').replace(/\/$/, '')
  const fundCache = new Map<string, { config: any; fundName: string; from?: string } | null>()

  for (const p of (prefs as any[]) ?? []) {
    if (opts.deadline && Date.now() > opts.deadline) break
    if (p.last_digest_sent_on && p.last_digest_sent_on >= today) { out.skipped++; continue }
    try {
      const { data: m } = await db.from('fund_members').select('role').eq('fund_id', p.fund_id).eq('user_id', p.user_id).maybeSingle()
      if (!m) { out.skipped++; continue }
      if (!fundCache.has(p.fund_id)) {
        const config = await getOutboundConfig(admin, p.fund_id, 'system')
        const [{ data: fund }, { data: fs }] = await Promise.all([
          db.from('funds').select('name').eq('id', p.fund_id).maybeSingle(),
          db.from('fund_settings').select('system_email_from_name, system_email_from_address').eq('fund_id', p.fund_id).maybeSingle(),
        ])
        const fundName = fs?.system_email_from_name || fund?.name || 'Portfolio'
        fundCache.set(p.fund_id, config ? { config, fundName, from: fs?.system_email_from_address ? `${fundName} <${fs.system_email_from_address}>` : undefined } : null)
      }
      const fund = fundCache.get(p.fund_id)
      if (!fund) { out.skipped++; continue }
      const content = await loadDigest(admin, { fundId: p.fund_id, userId: p.user_id, role: m.role }, now)
      if (!content || isEmptyDigest(content)) {
        await db.from('note_notification_preferences').update({ last_digest_sent_on: today }).eq('user_id', p.user_id).eq('fund_id', p.fund_id)
        out.skipped++
        continue
      }
      const { data: { user } } = await admin.auth.admin.getUserById(p.user_id)
      if (!user?.email) { out.skipped++; continue }
      await sendOutboundEmail(fund.config, {
        to: user.email,
        from: fund.from,
        subject: digestSubject(fund.fundName, content),
        html: digestHtml(content, { fundName: fund.fundName, siteUrl }),
      })
      await db.from('note_notification_preferences').update({ last_digest_sent_on: today }).eq('user_id', p.user_id).eq('fund_id', p.fund_id)
      out.sent++
    } catch (e) {
      console.error('[weekly-digest]', e instanceof Error ? e.message : e)
      out.failed++
    }
  }
  return out
}
