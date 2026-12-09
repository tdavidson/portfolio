// Follow-up emails to portfolio companies that have not answered the quarterly data request.
// Pure: settings, the schedule and the rendered email. The database side is followups-service.ts.
//
// Off unless a fund turns it on. The fund chooses the subject and text (with placeholders), the
// days before the due date to send, whether to send on the due date, and how often and how many
// times to follow up once it has passed. Each step is sent at most once per company and quarter.

import { addDays, daysBetween } from '@/lib/reminders/dates'

export interface FollowupSettings {
  subject: string
  body: string
  /** Days before the responses-due date to send a reminder, e.g. [7, 2]. */
  daysBefore: number[]
  onDueDate: boolean
  /** Days between follow-ups once the due date has passed; 0 for none. */
  overdueEveryDays: number
  /** How many follow-ups after the due date, at most. */
  maxOverdue: number
  cc: string | null
  bcc: string | null
  /**
   * Also follow up with a company that has reported some of its metrics for the quarter but not
   * all of them. Off: only companies that have reported nothing are followed up.
   */
  chasePartial: boolean
  /**
   * Send each follow-up as a reply to the company's request email ("Re:" its subject, in the same
   * conversation) instead of with its own subject.
   */
  replyInThread: boolean
}

export const PLACEHOLDERS = ['company', 'period', 'dueDate', 'fund', 'missingMetrics'] as const

export const DEFAULT_FOLLOWUP: FollowupSettings = {
  subject: 'Reminder: {{period}} information request',
  body: `Hi {{company}} team,

A quick reminder about our {{period}} information request. We'd appreciate your materials by {{dueDate}}.

Still to come: {{missingMetrics}}.

If you've already sent them, thank you, and please ignore this note.

Thanks,
{{fund}}`,
  daysBefore: [3],
  onDueDate: true,
  overdueEveryDays: 7,
  maxOverdue: 2,
  cc: null,
  bcc: null,
  chasePartial: false,
  replyInThread: false,
}

const MAX_SUBJECT = 200
const MAX_BODY = 10_000
const MAX_DAYS = 60
const MAX_STEPS = 10

function intIn(v: unknown, min: number, max: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
}

/** A stored settings value (jsonb, possibly partial or from an older shape) with defaults filled in. */
export function normalizeFollowupSettings(raw: unknown): FollowupSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const days = Array.isArray(r.daysBefore)
    ? Array.from(new Set(r.daysBefore.map(d => intIn(d, 1, MAX_DAYS)).filter((d): d is number => d !== null))).sort((a, b) => b - a)
    : DEFAULT_FOLLOWUP.daysBefore
  return {
    subject: typeof r.subject === 'string' && r.subject.trim() ? r.subject : DEFAULT_FOLLOWUP.subject,
    body: typeof r.body === 'string' && r.body.trim() ? r.body : DEFAULT_FOLLOWUP.body,
    daysBefore: days,
    onDueDate: typeof r.onDueDate === 'boolean' ? r.onDueDate : DEFAULT_FOLLOWUP.onDueDate,
    overdueEveryDays: intIn(r.overdueEveryDays, 0, MAX_DAYS) ?? DEFAULT_FOLLOWUP.overdueEveryDays,
    maxOverdue: intIn(r.maxOverdue, 0, MAX_STEPS) ?? DEFAULT_FOLLOWUP.maxOverdue,
    cc: typeof r.cc === 'string' && r.cc.trim() ? r.cc.trim() : null,
    bcc: typeof r.bcc === 'string' && r.bcc.trim() ? r.bcc.trim() : null,
    chasePartial: r.chasePartial === true,
    replyInThread: r.replyInThread === true,
  }
}

/**
 * Check a change to the settings. Only the fields sent change; the rest keep `current`. Returns the
 * whole new value, or what is wrong.
 */
export function parseFollowupUpdate(
  input: Record<string, unknown>,
  current: FollowupSettings,
  checkAddresses: (list: string) => string | null,
): { value: FollowupSettings } | { error: string } {
  const next: FollowupSettings = { ...current, daysBefore: [...current.daysBefore] }
  if ('subject' in input) {
    if (typeof input.subject !== 'string' || !input.subject.trim()) return { error: 'The subject cannot be empty.' }
    if (input.subject.length > MAX_SUBJECT) return { error: `The subject is longer than ${MAX_SUBJECT} characters.` }
    next.subject = input.subject.trim()
  }
  if ('body' in input) {
    if (typeof input.body !== 'string' || !input.body.trim()) return { error: 'The email text cannot be empty.' }
    if (input.body.length > MAX_BODY) return { error: `The email text is longer than ${MAX_BODY} characters.` }
    next.body = input.body.replace(/\r\n/g, '\n').trim()
  }
  if ('daysBefore' in input) {
    if (!Array.isArray(input.daysBefore)) return { error: 'daysBefore must be a list of whole days, e.g. [7, 2].' }
    const days = input.daysBefore.map(d => intIn(d, 1, MAX_DAYS))
    if (days.some(d => d === null)) return { error: `Days before the due date must be whole numbers from 1 to ${MAX_DAYS}.` }
    const unique = Array.from(new Set(days as number[])).sort((a, b) => b - a)
    if (unique.length > MAX_STEPS) return { error: `At most ${MAX_STEPS} reminders before the due date.` }
    next.daysBefore = unique
  }
  if ('onDueDate' in input) {
    if (typeof input.onDueDate !== 'boolean') return { error: 'onDueDate must be true or false.' }
    next.onDueDate = input.onDueDate
  }
  if ('overdueEveryDays' in input) {
    const v = intIn(input.overdueEveryDays, 0, MAX_DAYS)
    if (v === null) return { error: `Days between overdue follow-ups must be a whole number from 0 (none) to ${MAX_DAYS}.` }
    next.overdueEveryDays = v
  }
  if ('maxOverdue' in input) {
    const v = intIn(input.maxOverdue, 0, MAX_STEPS)
    if (v === null) return { error: `The number of overdue follow-ups must be from 0 to ${MAX_STEPS}.` }
    next.maxOverdue = v
  }
  for (const field of ['chasePartial', 'replyInThread'] as const) {
    if (!(field in input)) continue
    if (typeof input[field] !== 'boolean') return { error: `${field} must be true or false.` }
    next[field] = input[field] as boolean
  }
  for (const field of ['cc', 'bcc'] as const) {
    if (!(field in input)) continue
    const v = input[field]
    if (v !== null && typeof v !== 'string') return { error: `${field} must be a list of addresses or empty.` }
    const list = (v ?? '').trim()
    if (list) {
      const bad = checkAddresses(list)
      if (bad) return { error: `Invalid ${field.toUpperCase()} address: ${bad}` }
    }
    next[field] = list || null
  }
  return { value: next }
}

export interface FollowupStep {
  /** b<N> N days before due, d0 on the due date, o<N> the Nth follow-up after it. */
  key: string
  date: string
  label: string
}

/**
 * Every step of the schedule for a due date, earliest first. Steps on or before the day the request
 * went out are left out, so a request sent two days before its due date never gets a "3 days
 * before" follow-up the next morning.
 */
export function followupSchedule(settings: FollowupSettings, dueDate: string, sentDate: string | null): FollowupStep[] {
  const steps: FollowupStep[] = []
  for (const n of settings.daysBefore) {
    steps.push({ key: `b${n}`, date: addDays(dueDate, -n), label: `${n} day${n === 1 ? '' : 's'} before the due date` })
  }
  if (settings.onDueDate) steps.push({ key: 'd0', date: dueDate, label: 'On the due date' })
  if (settings.overdueEveryDays > 0) {
    for (let i = 1; i <= settings.maxOverdue; i++) {
      const days = i * settings.overdueEveryDays
      steps.push({ key: `o${i}`, date: addDays(dueDate, days), label: `${days} day${days === 1 ? '' : 's'} after the due date` })
    }
  }
  return steps
    .filter(s => !sentDate || daysBetween(sentDate, s.date) > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** The steps due by `today` that have not been sent yet. */
export function stepsToSend(schedule: FollowupStep[], today: string, sentKeys: Set<string>): FollowupStep[] {
  return schedule.filter(s => s.date <= today && !sentKeys.has(s.key))
}

/** The next step still to come after `today`, or null when the schedule is finished. */
export function nextStep(schedule: FollowupStep[], today: string, sentKeys: Set<string>): FollowupStep | null {
  return schedule.find(s => s.date > today && !sentKeys.has(s.key)) ?? null
}

/** "December 15, 2026" from YYYY-MM-DD, independent of the server's time zone. */
export function formatDueDate(iso: string | null): string {
  if (!iso) return 'the due date'
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export interface FollowupVars {
  company: string
  period: string
  dueDate: string | null
  fund: string
  /** The company's metrics not yet reported for the period, by name. */
  missingMetrics?: string[]
}

/** "Revenue, Cash and Burn rate", or a general phrase when the list is empty or unknown. */
export function listMissing(names: string[] | undefined): string {
  const list = (names ?? []).filter(Boolean)
  if (list.length === 0) return 'the materials requested'
  if (list.length === 1) return list[0]
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

function fill(template: string, vars: FollowupVars): string {
  const values: Record<string, string> = {
    company: vars.company,
    period: vars.period,
    dueDate: formatDueDate(vars.dueDate),
    fund: vars.fund,
    missingMetrics: listMissing(vars.missingMetrics),
  }
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => values[key] ?? whole)
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The email for one company: placeholders filled, the text as entered, and an HTML version of it. */
export function renderFollowup(settings: Pick<FollowupSettings, 'subject' | 'body'>, vars: FollowupVars): { subject: string; text: string; html: string } {
  const subject = fill(settings.subject, vars).replace(/[\r\n]+/g, ' ').trim()
  const text = fill(settings.body, vars)
  const html = escapeHtml(text).split('\n').join('<br>\n')
  return { subject, text, html }
}
