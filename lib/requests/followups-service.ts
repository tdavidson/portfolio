// The database side of company follow-ups (pure rules in followups.ts): load where each company
// stands, save the fund's settings, and send. One implementation for the Asks page, the MCP tools
// and the daily cron, so all three agree on who is still owed a follow-up.
//
// Which request: the fund's most recent sent data request that names a quarter. A company is owed
// follow-ups while it has a contact email and has not responded for that quarter (the same rule as
// the response tracker: KPI values recorded, unless the team marked it otherwise).

import type { SupabaseClient } from '@supabase/supabase-js'
import { getOutboundConfig, parseAddressList, sendOutboundEmail } from '@/lib/email'
import { isoDate } from '@/lib/reminders/dates'
import { isOutstanding, metricQuarter, parseDueDate, resolveResponseStatus, type ResponseStatus } from '@/lib/requests/response-status'
import {
  followupSchedule, nextStep, normalizeFollowupSettings, parseFollowupUpdate, renderFollowup, stepsToSend,
  type FollowupSettings, type FollowupStep,
} from './followups'

type Db = SupabaseClient

export interface FollowupRequest {
  id: string
  year: number
  quarter: number
  period: string
  dueDate: string | null
  sentAt: string | null
  subject: string
}

export interface FollowupCompany {
  id: string
  name: string
  emails: string[]
  status: ResponseStatus
  outstanding: boolean
  /** Active metrics with no value for the request's quarter, by name. */
  missingMetrics: string[]
  sent: { step: string; sentAt: string; error: string | null }[]
  /** Due today (or missed) and not sent yet: the next automatic run sends one email for these. */
  dueNow: FollowupStep[]
  next: FollowupStep | null
}

export interface FollowupState {
  enabled: boolean
  settings: FollowupSettings
  fundName: string
  provider: string | null
  request: FollowupRequest | null
  schedule: FollowupStep[]
  companies: FollowupCompany[]
  today: string
}

function check<T>(label: string, res: { data: T | null; error: { message: string } | null }): T | null {
  if (res.error) throw new Error(`follow-ups: ${label} load failed: ${res.error.message}`)
  return res.data
}

/** The settings, the request they follow up on, and every company's place in the schedule. */
export async function loadFollowupState(admin: Db, fundId: string, opts: { today?: string } = {}): Promise<FollowupState> {
  const today = opts.today ?? isoDate(new Date())
  const db = admin as any
  const [settingsRes, fundRes, requestRes] = await Promise.all([
    db.from('fund_settings').select('company_followup_enabled, company_followup_settings, asks_email_provider').eq('fund_id', fundId).maybeSingle(),
    db.from('funds').select('name').eq('id', fundId).maybeSingle(),
    db.from('email_requests').select('id, subject, quarter, year, quarter_label, due_date, sent_at')
      .eq('fund_id', fundId).eq('status', 'sent').not('quarter', 'is', null).not('year', 'is', null)
      .order('sent_at', { ascending: false }).limit(1),
  ])
  const s = check<Record<string, any>>('fund_settings', settingsRes)
  const fund = check<{ name?: string }>('funds', fundRes)
  const latest = (check<any[]>('email_requests', requestRes) ?? [])[0] ?? null

  const settings = normalizeFollowupSettings(s?.company_followup_settings)
  const base = {
    enabled: !!s?.company_followup_enabled,
    settings,
    fundName: fund?.name ?? 'Our team',
    provider: (s?.asks_email_provider as string | null) ?? null,
    today,
  }
  if (!latest) return { ...base, request: null, schedule: [], companies: [] }

  const request: FollowupRequest = {
    id: latest.id,
    year: latest.year,
    quarter: latest.quarter,
    period: latest.quarter_label || `Q${latest.quarter} ${latest.year}`,
    dueDate: latest.due_date ?? null,
    sentAt: latest.sent_at ?? null,
    subject: latest.subject ?? '',
  }
  const schedule = request.dueDate ? followupSchedule(settings, request.dueDate, request.sentAt ? request.sentAt.slice(0, 10) : null) : []

  const [companiesRes, metricsRes, overridesRes, sendsRes, defsRes] = await Promise.all([
    db.from('companies').select('id, name, contact_email')
      .eq('fund_id', fundId).eq('holding_type', 'company').eq('status', 'active').order('name'),
    db.from('metric_values').select('company_id, metric_id, period_quarter, period_month')
      .eq('fund_id', fundId).eq('period_year', request.year).limit(20000),
    db.from('ask_response_overrides').select('company_id, status')
      .eq('fund_id', fundId).eq('year', request.year).eq('quarter', request.quarter),
    db.from('company_followup_sends').select('company_id, step_key, sent_at, error')
      .eq('fund_id', fundId).eq('year', request.year).eq('quarter', request.quarter).order('sent_at'),
    db.from('metrics').select('id, company_id, name, display_order, is_active').eq('fund_id', fundId).order('display_order'),
  ])
  const companies = (check<any[]>('companies', companiesRes) ?? [])
  const reported = new Set<string>()
  const reportedMetrics = new Set<string>()
  for (const mv of (check<any[]>('metric_values', metricsRes) ?? [])) {
    if (metricQuarter(mv) === request.quarter) {
      reported.add(mv.company_id)
      if (mv.metric_id) reportedMetrics.add(mv.metric_id)
    }
  }
  // A failed read of the definitions (an older install) leaves every list empty: the placeholder
  // then reads "the materials requested" and partial reporters are not chased.
  const missingByCompany = new Map<string, string[]>()
  for (const m of (defsRes?.error ? [] : (defsRes?.data ?? [])) as { id: string; company_id: string; name: string; is_active: boolean | null }[]) {
    if (m.is_active === false || reportedMetrics.has(m.id)) continue
    const list = missingByCompany.get(m.company_id) ?? []
    list.push(m.name)
    missingByCompany.set(m.company_id, list)
  }
  const overrides = new Map<string, string>()
  for (const o of (check<any[]>('ask_response_overrides', overridesRes) ?? [])) overrides.set(o.company_id, o.status)
  const sends = new Map<string, FollowupCompany['sent']>()
  for (const r of (check<any[]>('company_followup_sends', sendsRes) ?? [])) {
    const list = sends.get(r.company_id) ?? []
    list.push({ step: r.step_key, sentAt: r.sent_at, error: r.error ?? null })
    sends.set(r.company_id, list)
  }

  return {
    ...base,
    request,
    schedule,
    companies: companies.map(c => {
      const emails = ((c.contact_email as string[] | null) ?? []).map(e => e.trim()).filter(Boolean)
      const status = resolveResponseStatus(reported.has(c.id), overrides.get(c.id))
      const sent = sends.get(c.id) ?? []
      // A failed send is not "sent": the next run tries that step again.
      const sentKeys = new Set(sent.filter(x => !x.error).map(x => x.step))
      const missingMetrics = missingByCompany.get(c.id) ?? []
      // Partly reported (some values, no override from the team) counts when the fund chases it.
      const partial = settings.chasePartial && status === 'yes' && !overrides.has(c.id) && missingMetrics.length > 0
      const outstanding = (isOutstanding(status) || partial) && emails.length > 0
      return {
        id: c.id,
        name: c.name,
        emails,
        status,
        outstanding,
        missingMetrics,
        sent,
        dueNow: outstanding ? stepsToSend(schedule, today, sentKeys) : [],
        next: outstanding ? nextStep(schedule, today, sentKeys) : null,
      }
    }),
  }
}

/** Turn follow-ups on or off and change any of the settings, and optionally the request's due date. */
export async function saveFollowupSettings(
  admin: Db,
  ctx: { fundId: string },
  input: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = admin as any
  const { data: row, error: readError } = await db.from('fund_settings')
    .select('company_followup_settings').eq('fund_id', ctx.fundId).maybeSingle()
  if (readError) return { ok: false, error: readError.message }

  const { enabled, dueDate, ...fields } = input
  const parsed = parseFollowupUpdate(fields, normalizeFollowupSettings(row?.company_followup_settings), list => parseAddressList(list).invalid ?? null)
  if ('error' in parsed) return { ok: false, error: parsed.error }
  if (enabled !== undefined && typeof enabled !== 'boolean') return { ok: false, error: 'enabled must be true or false.' }

  if (dueDate !== undefined) {
    const due = dueDate === null || dueDate === '' ? null : parseDueDate(dueDate)
    if (dueDate && !due) return { ok: false, error: 'The due date must be a real date, YYYY-MM-DD.' }
    const { data: latest } = await db.from('email_requests').select('quarter, year')
      .eq('fund_id', ctx.fundId).eq('status', 'sent').not('quarter', 'is', null).not('year', 'is', null)
      .order('sent_at', { ascending: false }).limit(1)
    const req = (latest ?? [])[0]
    if (!req) return { ok: false, error: 'There is no sent data request to set a due date on. Send the request first.' }
    // Every send for that quarter carries the date, so the response tracker and reminders agree.
    const { error } = await db.from('email_requests').update({ due_date: due })
      .eq('fund_id', ctx.fundId).eq('status', 'sent').eq('quarter', req.quarter).eq('year', req.year)
    if (error) return { ok: false, error: error.message }
  }

  const update: Record<string, unknown> = { company_followup_settings: parsed.value }
  if (typeof enabled === 'boolean') update.company_followup_enabled = enabled
  const { error } = await db.from('fund_settings').update(update).eq('fund_id', ctx.fundId)
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}

export interface FollowupSendResult {
  company: string
  to: string
  ok: boolean
  error?: string
  steps?: string[]
}

export interface FollowupPreview {
  provider: string | null
  from: string
  emails: { companyId: string; company: string; to: string; cc: string | null; bcc: string | null; subject: string; text: string }[]
}

type SendMode =
  /** The daily run: each outstanding company with a step due gets one email. */
  | { kind: 'scheduled' }
  /** An admin's "send now", to the chosen outstanding companies, whatever the schedule says. */
  | { kind: 'manual'; companyIds: string[] | 'all'; userId: string }

function fromLabel(provider: string | null): string {
  if (provider === 'outlook') return 'the connected Outlook mailbox'
  if (provider === 'gmail') return 'the connected Gmail account'
  return provider ? `the fund's ${provider} sender` : 'no provider (sending is off)'
}

function pick(state: FollowupState, mode: SendMode): { company: FollowupCompany; steps: FollowupStep[] }[] {
  if (mode.kind === 'scheduled') {
    return state.companies.filter(c => c.outstanding && c.dueNow.length > 0).map(c => ({ company: c, steps: c.dueNow }))
  }
  const wanted = mode.companyIds === 'all' ? null : new Set(mode.companyIds)
  return state.companies
    .filter(c => c.outstanding && (!wanted || wanted.has(c.id)))
    .map(c => ({ company: c, steps: [] }))
}

/** What the emails would be, without sending: for the review step and an assistant's preview. */
export function previewFollowups(state: FollowupState, mode: SendMode): FollowupPreview {
  return {
    provider: state.provider,
    from: fromLabel(state.provider),
    emails: pick(state, mode).map(({ company }) => {
      const r = renderFollowup(state.settings, { company: company.name, period: state.request?.period ?? '', dueDate: state.request?.dueDate ?? null, fund: state.fundName, missingMetrics: company.missingMetrics })
      return {
        companyId: company.id, company: company.name, to: company.emails.join(', '), cc: state.settings.cc, bcc: state.settings.bcc,
        subject: state.settings.replyInThread && state.request?.subject ? replySubject(state.request.subject) : r.subject,
        text: r.text,
      }
    }),
  }
}

/**
 * Send follow-ups. `test` sends the first email once to that address instead, subject marked
 * [Test], and records nothing. Each company gets at most one email per call; a scheduled run records
 * every step it covered, so catching up after a missed day sends one email, not several.
 */
export async function sendFollowups(
  admin: Db,
  fundId: string,
  mode: SendMode,
  opts: { today?: string; test?: string; settingsOverride?: Pick<FollowupSettings, 'subject' | 'body'> } = {},
): Promise<{ sent: number; failed: number; results: FollowupSendResult[]; test?: boolean }> {
  const state = await loadFollowupState(admin, fundId, { today: opts.today })
  if (!state.request) throw new Error('No data request has been sent yet, so there is nothing to follow up on.')
  if (mode.kind === 'scheduled' && !state.request.dueDate) return { sent: 0, failed: 0, results: [] }
  const config = await getOutboundConfig(admin, fundId, 'asks')
  if (!config) throw new Error('No email provider is set for asks. Choose one in Settings > Outbound email.')

  const settings = opts.settingsOverride ? { ...state.settings, ...opts.settingsOverride } : state.settings
  const targets = pick(state, mode)
  const vars = (name: string, missingMetrics?: string[]) => ({ company: name, period: state.request!.period, dueDate: state.request!.dueDate, fund: state.fundName, missingMetrics })
  const threads = settings.replyInThread ? await requestThreads(admin, fundId, state.request.year, state.request.quarter) : new Map<string, RequestThread>()

  if (opts.test) {
    const sample = targets[0]?.company.name ?? state.companies[0]?.name ?? 'Acme'
    const r = renderFollowup(settings, vars(sample))
    const to = opts.test
    try {
      await sendOutboundEmail(config, { to, subject: `[Test] ${r.subject}`, html: r.html })
      return { sent: 1, failed: 0, results: [{ company: sample, to, ok: true }], test: true }
    } catch (err) {
      return { sent: 0, failed: 1, results: [{ company: sample, to, ok: false, error: err instanceof Error ? err.message : 'send failed' }], test: true }
    }
  }

  const results: FollowupSendResult[] = []
  const db = admin as any
  for (const { company, steps } of targets) {
    const to = company.emails.join(', ')
    const r = renderFollowup(settings, vars(company.name, company.missingMetrics))
    const keys = mode.kind === 'scheduled' ? steps.map(s => s.key) : [`manual:${new Date().toISOString()}`]
    const thread = threads.get(company.id)
    let error: string | null = null
    try {
      await sendOutboundEmail(config, {
        to, subject: thread ? replySubject(thread.subject) : r.subject, html: r.html, cc: settings.cc ?? undefined, bcc: settings.bcc ?? undefined,
        ...(thread ? {
          inReplyTo: thread.rfcMessageId ?? undefined,
          references: thread.rfcMessageId ?? undefined,
          threadId: config.provider === thread.provider ? thread.threadId ?? undefined : undefined,
        } : {}),
      })
    } catch (err) {
      error = err instanceof Error ? err.message : 'send failed'
    }
    // Upsert, so a retried step that failed before is overwritten by today's outcome.
    const { error: logError } = await db.from('company_followup_sends').upsert(
      keys.map(step_key => ({
        fund_id: fundId,
        company_id: company.id,
        year: state.request!.year,
        quarter: state.request!.quarter,
        step_key,
        recipients: to,
        error: error ? error.slice(0, 500) : null,
        sent_by: mode.kind === 'manual' ? mode.userId : null,
        sent_at: new Date().toISOString(),
      })),
      { onConflict: 'fund_id,company_id,year,quarter,step_key' },
    )
    if (logError) console.error('[company-followups] log failed', logError.message)
    results.push({ company: company.name, to, ok: !error, ...(error ? { error } : {}), steps: keys })
  }
  return { sent: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results }
}

/** "Re: <subject>", without stacking a second "Re:". */
export function replySubject(subject: string): string {
  const s = subject.replace(/[\r\n]+/g, ' ').trim()
  return /^re:/i.test(s) ? s : `Re: ${s}`
}

interface RequestThread { provider: string; subject: string; threadId: string | null; rfcMessageId: string | null }

/** Each company's most recent request email for the quarter, to reply to. Empty on an older install. */
async function requestThreads(admin: Db, fundId: string, year: number, quarter: number): Promise<Map<string, RequestThread>> {
  const db = admin as any
  const { data: requests } = await db.from('email_requests').select('id')
    .eq('fund_id', fundId).eq('status', 'sent').eq('year', year).eq('quarter', quarter)
  const ids = ((requests ?? []) as { id: string }[]).map(r => r.id)
  const out = new Map<string, RequestThread>()
  if (ids.length === 0) return out
  const { data, error } = await db.from('email_request_messages')
    .select('company_id, provider, subject, thread_id, rfc_message_id, created_at')
    .eq('fund_id', fundId).in('request_id', ids).order('created_at', { ascending: false })
  if (error) return out
  for (const m of (data ?? []) as any[]) {
    if (!out.has(m.company_id)) out.set(m.company_id, { provider: m.provider, subject: m.subject, threadId: m.thread_id ?? null, rfcMessageId: m.rfc_message_id ?? null })
  }
  return out
}
