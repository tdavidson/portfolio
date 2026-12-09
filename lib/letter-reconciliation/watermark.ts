// What has changed in a vehicle's figures for a quarter since a moment: postings, investment
// transactions, NAV statements, capital notices and recorded performance figures dated on or before
// the quarter end, written after it. A reconciliation run and a figure set each keep the newest such
// change they read (their watermark); anything written later makes them out of date, and the change
// is named so the reviewer knows what moved.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ACTUAL_BOOK } from '@/lib/accounting/books'

export interface FigureChange {
  kind: 'posting' | 'transaction' | 'nav_statement' | 'notice' | 'reported_figure'
  /** The date the change is dated (on or before the quarter end). */
  date: string
  /** When it was written. */
  at: string
  label: string
}

const LIMIT = 20
const iso = (v: unknown) => (v ? String(v) : '')
const later = (a: string | null | undefined, b: string | null | undefined) => (a && (!b || a > b) ? a : b ?? a ?? null)

/**
 * Changes dated on or before `quarterEnd` and written after `since` (all of them, newest first, when
 * `since` is null: used to find the watermark). Every read is optional: a table a database lacks
 * contributes nothing rather than failing the check.
 */
export async function figureChanges(
  admin: SupabaseClient, fundId: string, vehicle: { id: string; name: string }, quarterEnd: string, since: string | null,
): Promise<FigureChange[]> {
  const db = admin as any
  const after = (q: any, col: string) => (since ? q.gt(col, since) : q)
  const [entries, posted, txns, navs, notices, figures] = await Promise.all([
    after(db.from('journal_entries').select('id, entry_date, memo, created_at, posted_at')
      .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).eq('book', ACTUAL_BOOK).eq('status', 'posted')
      .lte('entry_date', quarterEnd), 'created_at').order('created_at', { ascending: false }).limit(LIMIT),
    after(db.from('journal_entries').select('id, entry_date, memo, created_at, posted_at')
      .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).eq('book', ACTUAL_BOOK).eq('status', 'posted')
      .lte('entry_date', quarterEnd), 'posted_at').order('posted_at', { ascending: false }).limit(LIMIT),
    after(db.from('investment_transactions').select('id, transaction_type, transaction_date, updated_at, companies(name)')
      .eq('fund_id', fundId).eq('portfolio_group', vehicle.name).lte('transaction_date', quarterEnd), 'updated_at')
      .order('updated_at', { ascending: false }).limit(LIMIT),
    after(db.from('fund_nav_statements').select('id, as_of_date, created_at, companies(name)')
      .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).lte('as_of_date', quarterEnd), 'created_at')
      .order('created_at', { ascending: false }).limit(LIMIT),
    after(db.from('fund_capital_events').select('id, kind, event_date, created_at, companies(name)')
      .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).lte('event_date', quarterEnd), 'created_at')
      .order('created_at', { ascending: false }).limit(LIMIT),
    after(db.from('vehicle_reported_figures').select('id, metric, basis, as_of, recorded_at')
      .eq('fund_id', fundId).eq('vehicle_id', vehicle.id).eq('as_of', quarterEnd), 'recorded_at')
      .order('recorded_at', { ascending: false }).limit(LIMIT),
  ])
  const rows = (r: any) => (r?.error ? [] : ((r?.data as any[]) ?? []))
  const out: FigureChange[] = []
  const seenEntries = new Set<string>()
  for (const e of [...rows(entries), ...rows(posted)]) {
    if (seenEntries.has(e.id)) continue
    seenEntries.add(e.id)
    out.push({ kind: 'posting', date: iso(e.entry_date), at: later(iso(e.posted_at), iso(e.created_at)) ?? '', label: `Journal entry ${iso(e.entry_date)}${e.memo ? `: ${String(e.memo).slice(0, 80)}` : ''}` })
  }
  for (const t of rows(txns)) out.push({ kind: 'transaction', date: iso(t.transaction_date), at: iso(t.updated_at), label: `${t.companies?.name ?? 'Holding'} ${String(t.transaction_type).replace(/_/g, ' ')} ${iso(t.transaction_date)}` })
  for (const n of rows(navs)) out.push({ kind: 'nav_statement', date: iso(n.as_of_date), at: iso(n.created_at), label: `${n.companies?.name ?? 'Fund holding'} NAV statement ${iso(n.as_of_date)}` })
  for (const n of rows(notices)) out.push({ kind: 'notice', date: iso(n.event_date), at: iso(n.created_at), label: `${n.companies?.name ?? 'Fund holding'} ${n.kind} notice ${iso(n.event_date)}` })
  for (const f of rows(figures)) out.push({ kind: 'reported_figure', date: iso(f.as_of), at: iso(f.recorded_at), label: `${f.basis} ${String(f.metric).toUpperCase()} recorded for ${iso(f.as_of)}` })
  return out
    .filter(c => c.at && (!since || c.at > since))
    .sort((a, b) => b.at.localeCompare(a.at))
}

/** The newest change dated on or before the quarter end: what a run or a set read up to. */
export async function latestFigureChange(
  admin: SupabaseClient, fundId: string, vehicle: { id: string; name: string }, quarterEnd: string,
): Promise<string | null> {
  const all = await figureChanges(admin, fundId, vehicle, quarterEnd, null)
  return all[0]?.at ?? null
}
