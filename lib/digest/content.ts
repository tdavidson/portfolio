// One member's digest: the events they picked, for a daily or weekly window, cut to what their
// access and entities let them see. The same content goes to email, Slack and the MCP `digest` tool,
// so the three never disagree.

import type { SupabaseClient } from '@supabase/supabase-js'
import { hasAccess, loadAccessContext, type AccessContext } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { listPendingActions } from '@/lib/pending-actions/service'
import { getWriteAction } from '@/lib/pending-actions/registry'
import { loadCloseStatus } from '@/lib/accounting/close-status'
import { loadReconciliationStatus } from '@/lib/statement-review/status'
import { collectReminders } from '@/lib/reminders/collect'
import { loadFundReminderData, loadReminderSettings } from '@/lib/reminders/load'
import { reminderSourceVisible } from '@/lib/reminders/access'
import { loadDigest, type DigestMove, type DigestNews, type DigestNote, type DigestReview, type DigestUpdate } from './weekly'
import { DIGEST_EVENTS, isDigestEventKey, periodDays, type DigestEvent, type DigestEventKey, type DigestPeriod } from './events'

export interface DigestApproval {
  id: string
  summary: string
  actionType: string
  createdAt: string
  /** Who staged it, by display name where known. */
  stagedBy: string | null
  /** Publishing to LPs: approved only in the app, where the person confirms it a second time. */
  confirmInApp: boolean
}

export interface DigestCloseItem {
  vehicleId: string
  entity: string
  /** closed (with checks open), reopened, late or due. */
  close: string
  review: string
  openChecks: number
  lpReportingDue: string | null
}

export interface DigestStatementReviewItem {
  vehicleId: string
  entity: string
  administrator: string | null
  /** missing, figures_in, open or ready (reviewed, waiting for sign-off). */
  state: string
  openErrors: number
  openWarnings: number
  lpReportingDue: string | null
  link: string
}

export interface DigestDeadline {
  source: string
  title: string
  detail: string | null
  dueDate: string
  state: string
  link: string
}

export interface MemberDigest {
  period: DigestPeriod
  /** Start of the window, ISO date. */
  since: string
  /** The events asked for that this member may see, in catalogue order. */
  events: DigestEventKey[]
  approvals?: { items: DigestApproval[]; more: boolean }
  companyUpdates?: DigestUpdate[]
  kpiMoves?: DigestMove[]
  unusualValues?: DigestReview[]
  teamNotes?: DigestNote[]
  companyNews?: DigestNews[]
  closeStatus?: { quarterEnd: string; label: string; items: DigestCloseItem[] }
  statementReview?: { quarterEnd: string; label: string; items: DigestStatementReviewItem[] }
  deadlines?: DigestDeadline[]
}

export interface DigestMember { fundId: string; userId: string; role: string }

/** Whether this member may see this event at all (before any entity cut). */
export function eventAvailable(event: DigestEvent, access: AccessContext): boolean {
  if (!event.access) return true
  if (event.access.allEntities && !access.vehicles.all) return false
  return event.access.any.some(a => hasAccess(access, a.domain, 'read', a.feature))
}

export function availableEvents(access: AccessContext): DigestEvent[] {
  return DIGEST_EVENTS.filter(e => eventAvailable(e, access))
}

/** True when nothing in it is worth sending. */
export function isEmptyMemberDigest(d: MemberDigest): boolean {
  return !(d.approvals?.items.length || d.companyUpdates?.length || d.kpiMoves?.length || d.unusualValues?.length
    || d.teamNotes?.length || d.companyNews?.length || d.closeStatus?.items.length || d.statementReview?.items.length
    || d.deadlines?.length)
}

/** Count of lines across the digest, for subjects and Slack previews. */
export function digestCounts(d: MemberDigest): Partial<Record<DigestEventKey, number>> {
  return {
    approvals: d.approvals?.items.length,
    company_updates: d.companyUpdates?.length,
    kpi_moves: d.kpiMoves?.length,
    unusual_values: d.unusualValues?.length,
    team_notes: d.teamNotes?.length,
    company_news: d.companyNews?.length,
    close_status: d.closeStatus?.items.length,
    statement_review: d.statementReview?.items.length,
    deadlines: d.deadlines?.length,
  }
}

const MAX_APPROVALS = 15
const MAX_DEADLINES = 15

/**
 * Build one member's digest. `events` are the keys they chose; any they may not see are dropped.
 * `since` overrides the window start (the MCP tool's "since I last asked").
 */
export async function loadMemberDigest(
  admin: SupabaseClient,
  member: DigestMember,
  opts: { period: DigestPeriod; events: readonly string[]; now?: Date; since?: string; access?: AccessContext },
): Promise<MemberDigest> {
  const now = opts.now ?? new Date()
  const access = opts.access ?? await loadAccessContext(admin, member.fundId, member.userId, member.role)
  const sinceIso = opts.since ?? new Date(now.getTime() - periodDays(opts.period) * 86_400_000).toISOString()
  const wanted = new Set(opts.events.filter(isDigestEventKey))
  const events = DIGEST_EVENTS.filter(e => wanted.has(e.key) && eventAvailable(e, access)).map(e => e.key)
  const on = (k: DigestEventKey) => events.includes(k)
  const out: MemberDigest = { period: opts.period, since: sinceIso.slice(0, 10), events }
  const visible = (id: string | null) => canSeeVehicle(access, id)

  const tasks: Promise<void>[] = []

  if (on('company_updates') || on('kpi_moves') || on('unusual_values') || on('team_notes') || on('company_news')) {
    tasks.push((async () => {
      const p = await loadDigest(admin, member, now, { since: sinceIso, access })
      if (!p) return
      if (on('company_updates')) out.companyUpdates = p.updates
      if (on('kpi_moves')) out.kpiMoves = p.moves
      if (on('unusual_values')) out.unusualValues = p.reviews
      if (on('team_notes')) out.teamNotes = p.notes
      if (on('company_news')) out.companyNews = p.news
    })())
  }

  if (on('approvals')) {
    tasks.push((async () => {
      // The same queue the Approvals page shows this person: an admin sees every change, a member
      // only what they staged, each cut to the member's entities.
      const { actions, nextCursor } = await listPendingActions(admin, { ...member, access, credentialKind: 'cookie' }, { limit: MAX_APPROVALS })
      const names = await memberNames(admin, member.fundId, actions.map(a => a.createdBy))
      out.approvals = {
        items: actions.map(a => ({
          id: a.id, summary: a.preview?.summary ?? a.actionType, actionType: a.actionType, createdAt: a.createdAt,
          stagedBy: names.get(a.createdBy) ?? null,
          confirmInApp: getWriteAction(a.actionType)?.personConfirms === true,
        })),
        more: !!nextCursor,
      }
    })())
  }

  if (on('close_status')) {
    tasks.push((async () => {
      const r = await loadCloseStatus(admin, member.fundId, {
        includeManco: hasAccess(access, 'management_company', 'read'), visible,
      }, now)
      if ('error' in r) return
      out.closeStatus = {
        quarterEnd: r.quarterEnd, label: r.label,
        items: r.entities
          .filter(e => (e.close !== 'closed' && e.close !== 'none') || e.openChecks.length > 0 || e.review === 'prepared')
          .map(e => ({
            vehicleId: e.vehicleId, entity: e.vehicle, close: e.close, review: e.review,
            openChecks: e.openChecks.length, lpReportingDue: e.lpReportingDue,
          })),
      }
    })())
  }

  if (on('statement_review')) {
    tasks.push((async () => {
      const r = await loadReconciliationStatus(admin, member.fundId, { visible }, now)
      if ('error' in r) return
      out.statementReview = {
        quarterEnd: r.quarterEnd, label: r.label,
        items: r.vehicles
          .filter(v => v.state === 'missing' || v.state === 'figures_in' || v.state === 'open' || v.state === 'ready')
          .map(v => ({
            vehicleId: v.vehicleId, entity: v.vehicle, administrator: v.administrator, state: v.state,
            openErrors: v.review?.openErrors ?? 0, openWarnings: v.review?.openWarnings ?? 0,
            lpReportingDue: v.lpReportingDue, link: v.link,
          })),
      }
    })())
  }

  if (on('deadlines')) {
    tasks.push((async () => {
      const today = now.toISOString().slice(0, 10)
      const settings = await loadReminderSettings(admin, member.fundId)
      const data = await loadFundReminderData(admin, member.fundId, today, settings.asksSendOffsetDays)
      // A daily digest keeps to what needs doing now; the weekly one looks ahead too.
      const states = opts.period === 'daily' ? ['overdue', 'due_soon'] : ['overdue', 'due_soon', 'upcoming']
      out.deadlines = collectReminders(data, today)
        .filter(i => reminderSourceVisible(access, i.source) && states.includes(i.state))
        .slice(0, MAX_DEADLINES)
        .map(i => ({ source: i.source, title: i.title, detail: i.detail ?? null, dueDate: i.dueDate, state: i.state, link: i.href }))
    })())
  }

  // One section failing (a table from a migration not applied yet) leaves the rest.
  const results = await Promise.allSettled(tasks)
  for (const r of results) if (r.status === 'rejected') console.error('[digest] section failed:', r.reason instanceof Error ? r.reason.message : r.reason)
  return out
}

async function memberNames(admin: SupabaseClient, fundId: string, ids: string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter(Boolean)))
  if (!unique.length) return new Map()
  const { data } = await (admin as any).from('fund_members').select('user_id, display_name').eq('fund_id', fundId).in('user_id', unique)
  return new Map(((data as any[]) ?? []).filter(r => r.display_name).map(r => [r.user_id as string, r.display_name as string]))
}
