// Automatic checks: built-in tests a checklist item can name, so an item is ticked from what the
// app already records rather than from someone's say-so. Each reads the fund's own data, changes
// nothing, and returns whether it passed and one line on why. An item whose check fails stays open
// with the result attached, for a person to look at.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { openCounts } from '@/lib/statement-review/status'
import { checkDef } from './check-catalogue'
import type { Subject } from './subjects'

export { CHECKS, checkDef, checksFor, type CheckDef } from './check-catalogue'

export interface CheckResult {
  passed: boolean
  summary: string
}

const pass = (summary: string): CheckResult => ({ passed: true, summary })
const failed = (summary: string): CheckResult => ({ passed: false, summary })
const fmtAmount = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 })

type Runner = (admin: SupabaseClient, fundId: string, s: Subject) => Promise<CheckResult>

const needsPeriod = (s: Subject): CheckResult | null =>
  !s.vehicle || !s.vehicleId || !s.periodEnd ? failed('This record has no vehicle and period to check.') : null

async function fiscalPeriod(admin: SupabaseClient, fundId: string, s: Subject) {
  const { data } = await (admin as any).from('fiscal_periods').select('id, status, period_end')
    .eq('fund_id', fundId).eq('portfolio_group', s.vehicle).eq('period_end', s.periodEnd).limit(1)
  return ((data ?? []) as any[])[0] ?? null
}

async function latestReview(admin: SupabaseClient, fundId: string, s: Subject) {
  const { data } = await (admin as any).from('statement_reviews').select('id, findings, signed_off_at, run_at')
    .eq('fund_id', fundId).eq('vehicle_id', s.vehicleId).eq('period_end', s.periodEnd)
    .order('run_at', { ascending: false }).limit(1)
  return ((data ?? []) as any[])[0] ?? null
}

async function entryPosted(admin: SupabaseClient, fundId: string, entryId: string | null, what: string): Promise<CheckResult> {
  if (!entryId) return failed(`The ${what} has no journal entry.`)
  const { data } = await (admin as any).from('journal_entries').select('status').eq('fund_id', fundId).eq('book', ACTUAL_BOOK).eq('id', entryId).maybeSingle()
  if (!data) return failed(`The ${what}'s journal entry is missing.`)
  return data.status === 'posted' ? pass(`The ${what}'s journal entry is posted.`) : failed(`The ${what}'s journal entry is ${data.status}.`)
}

async function linesPositive(admin: SupabaseClient, fundId: string, table: string, column: string, id: string, what: string): Promise<CheckResult> {
  const { data } = await (admin as any).from(table).select('amount').eq('fund_id', fundId).eq(column, id)
  const lines = ((data ?? []) as any[]).map(l => Number(l.amount))
  if (lines.length === 0) return failed(`The ${what} has no partner lines.`)
  const bad = lines.filter(a => !(a > 0)).length
  const total = lines.reduce((a, b) => a + b, 0)
  return bad === 0
    ? pass(`${lines.length} partner line${lines.length === 1 ? '' : 's'}, ${fmtAmount(total)} in all.`)
    : failed(`${bad} of ${lines.length} partner lines are zero or negative.`)
}

const RUNNERS: Record<string, Runner> = {
  period_closed: async (admin, fundId, s) => {
    const missing = needsPeriod(s); if (missing) return missing
    const p = await fiscalPeriod(admin, fundId, s)
    if (!p) return failed(`No period ending ${s.periodEnd} for ${s.vehicle}.`)
    return p.status === 'closed' ? pass(`The period ending ${s.periodEnd} is closed.`) : failed(`The period ending ${s.periodEnd} is open.`)
  },
  close_approved: async (admin, fundId, s) => {
    const missing = needsPeriod(s); if (missing) return missing
    const p = await fiscalPeriod(admin, fundId, s)
    if (!p || p.status !== 'closed') return failed(`The period ending ${s.periodEnd} is not closed yet.`)
    const { data } = await (admin as any).from('close_reviews').select('status, approved_at')
      .eq('fund_id', fundId).eq('fiscal_period_id', p.id).maybeSingle()
    if (!data) return failed('The close has no review on record.')
    return data.status === 'approved' ? pass('The close is approved.') : failed(`The close is ${data.status}, not approved.`)
  },
  no_draft_entries: async (admin, fundId, s) => {
    const missing = needsPeriod(s); if (missing) return missing
    const { count } = await (admin as any).from('journal_entries').select('id', { count: 'exact', head: true })
      .eq('fund_id', fundId).eq('book', ACTUAL_BOOK).eq('portfolio_group', s.vehicle).eq('status', 'draft').lte('entry_date', s.periodEnd)
    const n = count ?? 0
    return n === 0 ? pass(`No draft entries on or before ${s.periodEnd}.`) : failed(`${n} draft entr${n === 1 ? 'y' : 'ies'} dated on or before ${s.periodEnd}.`)
  },
  statement_review_no_open: async (admin, fundId, s) => {
    const missing = needsPeriod(s); if (missing) return missing
    const r = await latestReview(admin, fundId, s)
    if (!r) return failed(`No statement review for ${s.periodEnd}.`)
    const open = openCounts((r.findings ?? []) as any[])
    const n = open.error + open.warning
    return n === 0 ? pass('The latest review has no open errors or warnings.') : failed(`${open.error} error${open.error === 1 ? '' : 's'} and ${open.warning} warning${open.warning === 1 ? '' : 's'} still open.`)
  },
  statement_review_signed_off: async (admin, fundId, s) => {
    const missing = needsPeriod(s); if (missing) return missing
    const r = await latestReview(admin, fundId, s)
    if (!r) return failed(`No statement review for ${s.periodEnd}.`)
    return r.signed_off_at ? pass(`Signed off ${String(r.signed_off_at).slice(0, 10)}.`) : failed('The review is not signed off.')
  },
  call_issued: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('capital_calls').select('status').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    if (!data) return failed('The call is missing.')
    return data.status === 'issued' ? pass('The call is issued.') : failed(`The call is a ${data.status}.`)
  },
  call_lines: (admin, fundId, s) => linesPositive(admin, fundId, 'capital_call_lines', 'call_id', s.subjectId!, 'call'),
  call_posted: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('capital_calls').select('journal_entry_id').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    return entryPosted(admin, fundId, data?.journal_entry_id ?? null, 'call')
  },
  distribution_declared: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('distributions').select('status').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    if (!data) return failed('The distribution is missing.')
    return data.status === 'declared' ? pass('The distribution is declared.') : failed(`The distribution is ${data.status === 'void' ? 'void' : `a ${data.status}`}.`)
  },
  distribution_lines: (admin, fundId, s) => linesPositive(admin, fundId, 'distribution_lines', 'distribution_id', s.subjectId!, 'distribution'),
  distribution_posted: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('distributions').select('journal_entry_id').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    return entryPosted(admin, fundId, data?.journal_entry_id ?? null, 'distribution')
  },
  distribution_signed_off: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('distributions').select('*').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    if (!data) return failed('The distribution is missing.')
    return data.reviewed_at ? pass(`Signed off ${String(data.reviewed_at).slice(0, 10)}.`) : failed('Nobody has signed off the calculation.')
  },
  letter_final: async (admin, fundId, s) => {
    const { data } = await (admin as any).from('lp_letters').select('status').eq('fund_id', fundId).eq('id', s.subjectId).maybeSingle()
    if (!data) return failed('The letter is missing.')
    return data.status === 'final' ? pass('The letter is final.') : failed(`The letter is still a ${data.status}.`)
  },
}

/** Run one check on a subject. Never throws: a check that cannot run fails with the reason. */
export async function runCheck(admin: SupabaseClient, fundId: string, key: string, subject: Subject): Promise<CheckResult> {
  const def = checkDef(key)
  const runner = RUNNERS[key]
  if (!def || !runner) return failed(`Unknown check "${key}".`)
  if (!def.recordTypes.includes(subject.recordType)) return failed(`This check does not apply to a ${subject.recordType.replace('_', ' ')}.`)
  try {
    return await runner(admin, fundId, subject)
  } catch (e) {
    console.error('[checklists.check]', key, (e as Error).message)
    return failed('The check could not run.')
  }
}

/** Every check in the catalogue has a runner. Exported for the test. */
export const RUNNER_KEYS = Object.keys(RUNNERS)
