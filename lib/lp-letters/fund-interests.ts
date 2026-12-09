// A letter's fund interests: each fund the entity holds, as of the quarter end, from the fund
// register. Commitment, paid-in and distributions since inception, the quarter's calls and
// distributions and those after it, the NAV at the mark and its date, the value the app carries at
// the quarter end (NAV at the mark plus cash flows to the quarter end: the app computes it, the letter
// never does), the valuation status, and the documents on file for the quarter.
//
// Letters were written from direct companies only (aggregate.ts reads holding_type 'company'), so a
// fund-of-funds vehicle's letter had nothing about its funds. This is what the brief adds.

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadFofRaw, computeFofFromRaw } from '@/lib/portfolio/fof-load'
import type { ValuationStatus } from '@/lib/letter-reconciliation/types'

export interface FundInterest {
  company_id: string
  name: string
  manager: string | null
  commitment: number
  paid_in_itd: number
  distributions_itd: number
  unfunded: number
  calls_quarter: number
  distributions_quarter: number
  /** Calls and distributions dated after the quarter end, up to the day the brief was read: subsequent events. */
  calls_after_quarter: number
  distributions_after_quarter: number
  /** The manager's NAV at the mark, and the mark's date; null when no statement has arrived. */
  nav_at_mark: number | null
  mark_date: string | null
  /** What the app carries at the quarter end. */
  value_at_quarter_end: number
  valuation_status: ValuationStatus
  /** Ids of the documents behind this quarter's statement and notices (company_documents). */
  documents: string[]
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * How a fund holding is valued at `asOf`: 'statement' when the manager's statement on file is dated
 * that day, 'prior' when the latest on file is earlier (the value is rolled forward from it), and
 * 'mark_only' when no statement document backs the mark. One definition, for letters and
 * portfolio_summary alike.
 */
export function valuationStatusOf(
  raw: { navs: unknown[] }, companyId: string, asOf: string,
): { status: ValuationStatus; statement: { as_of_date: string; document_id?: string | null } | undefined } {
  const statement = (raw.navs as any[]).filter(n => n.company_id === companyId && n.as_of_date <= asOf)
    .sort((a, b) => String(a.as_of_date).localeCompare(String(b.as_of_date))).at(-1)
  const status: ValuationStatus = !statement || !statement.document_id ? 'mark_only' : statement.as_of_date === asOf ? 'statement' : 'prior'
  return { status, statement }
}

export async function loadFundInterests(
  admin: SupabaseClient, fundId: string, vehicle: string, quarterStart: string, quarterEnd: string, today = new Date().toISOString().slice(0, 10),
): Promise<FundInterest[]> {
  const raw = await loadFofRaw(admin, fundId, vehicle).catch(() => null)
  if (!raw) return []
  const { positions } = computeFofFromRaw(raw, quarterEnd)
  return positions
    .filter(p => p.commitment > 0 || p.contributed > 0 || p.carryingValue !== 0)
    .map(p => {
      const events = (raw.events as any[]).filter(e => e.company_id === p.companyId && e.status === 'confirmed')
      const sum = (kind: string, from: string, to: string) =>
        r2(events.filter(e => e.kind === kind && e.event_date >= from && e.event_date <= to).reduce((s, e) => s + Number(e.amount), 0))
      const dayAfter = new Date(Date.parse(`${quarterEnd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
      const { status, statement: stmt } = valuationStatusOf(raw, p.companyId, quarterEnd)
      const docs = new Set<string>()
      if (stmt?.document_id && stmt.as_of_date >= quarterStart) docs.add(stmt.document_id)
      for (const e of events) if (e.document_id && e.event_date >= quarterStart && e.event_date <= quarterEnd) docs.add(e.document_id)
      return {
        company_id: p.companyId, name: p.name, manager: p.managerName,
        commitment: r2(p.commitment), paid_in_itd: r2(p.contributed), distributions_itd: r2(p.distributed), unfunded: r2(p.unfunded),
        calls_quarter: sum('call', quarterStart, quarterEnd), distributions_quarter: sum('distribution', quarterStart, quarterEnd),
        calls_after_quarter: sum('call', dayAfter, today), distributions_after_quarter: sum('distribution', dayAfter, today),
        nav_at_mark: p.reportedNav == null ? null : r2(p.reportedNav), mark_date: p.navAsOf,
        value_at_quarter_end: r2(p.carryingValue), valuation_status: status, documents: [...docs],
      }
    })
}
