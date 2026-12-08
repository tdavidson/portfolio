// Booking token holdings' marks for a date, all at once.
//
// A stored price changes nothing on the books (quote-sync.ts). A mark is what moves a holding's
// value: an unrealized_gain_change struck from units times the stored price, booked by
// lib/portfolio/quote-marks.ts the same way as a listed share's, one (holding, entity) at a time.
// With dozens of token holdings that is dozens of clicks, so this lists every token holding of
// every entity past its cutover, shows the mark each owes on the date, and books the ones picked.
// Each mark is still its own transaction and entry; one refused does not stop the rest.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { bookQuoteMark, quoteMarkForHolding } from '@/lib/portfolio/quote-marks'
import { logActivity } from '@/lib/activity'
import { db, isDate, sees, today, writes, type WalletActor } from './service'

type Admin = SupabaseClient

export interface TokenMarkLine {
  companyId: string
  holding: string
  vehicle: string
  symbol: string | null
  units: number | null
  price: number | null
  quoteDate: string | null
  ledgerCarrying: number | null
  value: number | null
  /** The unrealized gain (positive) or loss (negative) the mark books. */
  delta: number | null
  /** Why there is nothing to book, in words a person can act on. */
  problem: string | null
}

/** The token holdings and the entities past their cutover on the date: the pairs that can owe a mark. */
async function pairs(admin: Admin, actor: WalletActor, date: string): Promise<Outcome<{ companyId: string; holding: string; vehicle: string }[]>> {
  const [{ data: cuts, error: cErr }, { data: tokens, error: tErr }] = await Promise.all([
    db(admin).from('crypto_cutovers').select('portfolio_group, cutover_date').eq('fund_id', actor.fundId).lte('cutover_date', date),
    db(admin).from('crypto_tokens').select('company_id, companies(name)').eq('fund_id', actor.fundId)
      .eq('status', 'active').eq('valuation', 'units').not('company_id', 'is', null),
  ])
  if (cErr) return dbFail(cErr, 'crypto-marks-cutovers')
  if (tErr) return dbFail(tErr, 'crypto-marks-tokens')
  const vehicles = ((cuts as any[]) ?? []).map(c => c.portfolio_group as string).filter(g => sees(actor, g))
  const holdings = new Map<string, string>()
  for (const t of (tokens as any[]) ?? []) holdings.set(t.company_id, t.companies?.name ?? 'Token holding')
  if (vehicles.length === 0 || holdings.size === 0) return done([])
  // Only pairs the entity actually holds: a transaction of that holding in that entity on or before the date.
  const { data: held, error: hErr } = await db(admin).from('investment_transactions').select('company_id, portfolio_group')
    .eq('fund_id', actor.fundId).in('company_id', Array.from(holdings.keys())).in('portfolio_group', vehicles).lte('transaction_date', date).limit(50_000)
  if (hErr) return dbFail(hErr, 'crypto-marks-held')
  const seen = new Set<string>()
  const out: { companyId: string; holding: string; vehicle: string }[] = []
  for (const r of (held as any[]) ?? []) {
    const k = `${r.company_id}|${r.portfolio_group}`
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ companyId: r.company_id, holding: holdings.get(r.company_id)!, vehicle: r.portfolio_group })
  }
  return done(out.sort((a, b) => a.vehicle.localeCompare(b.vehicle) || a.holding.localeCompare(b.holding)))
}

/** Every token holding's mark on a date, per entity, without booking anything. */
export async function previewTokenMarks(admin: Admin, actor: WalletActor, input: { date?: unknown }): Promise<Outcome<{ date: string; lines: TokenMarkLine[]; toBook: number }>> {
  const date = input.date === undefined ? today() : input.date
  if (!isDate(date)) return fail(400, 'date must be written YYYY-MM-DD.')
  if (date > today()) return fail(400, 'A mark cannot be struck for a date that has not come yet.')
  const ps = await pairs(admin, actor, date)
  if (!ps.ok) return ps
  const lines: TokenMarkLine[] = []
  // A few at a time: each check reads its entity's ledger.
  for (let i = 0; i < ps.value.length; i += 4) {
    const batch = await Promise.all(ps.value.slice(i, i + 4).map(async p => {
      const c = await quoteMarkForHolding(admin, actor.fundId, p.companyId, p.vehicle, date)
      const m = c.mark
      return {
        companyId: p.companyId, holding: p.holding, vehicle: p.vehicle, symbol: m?.symbol ?? null,
        units: m?.shares ?? null, price: m?.price ?? null, quoteDate: m?.quoteDate ?? null,
        ledgerCarrying: m ? Math.round(m.ledgerCarrying * 100) / 100 : null,
        value: m ? Math.round(m.derivedCarrying * 100) / 100 : null,
        delta: m ? Math.round(m.delta * 100) / 100 : null,
        problem: m ? null : c.problem,
      } satisfies TokenMarkLine
    }))
    lines.push(...batch)
  }
  return done({ date, lines, toBook: lines.filter(l => l.delta !== null).length })
}

/** Book the marks picked (or every one owed, with all: true) for a date. */
export async function bookTokenMarks(admin: Admin, actor: WalletActor, input: { date?: unknown; picks?: unknown; all?: unknown }, opts: { status?: 'posted' | 'draft' } = {}): Promise<Outcome<{
  date: string; booked: { companyId: string; vehicle: string; holding: string; delta: number; transactionId: string }[]; skipped: { companyId: string; vehicle: string; holding: string; reason: string }[]
}>> {
  const date = input.date
  if (!isDate(date)) return fail(400, 'date is required, written YYYY-MM-DD.')
  if (date > today()) return fail(400, 'A mark cannot be booked for a date that has not come yet.')
  const ps = await pairs(admin, actor, date)
  if (!ps.ok) return ps
  let chosen = ps.value
  if (input.all !== true) {
    if (!Array.isArray(input.picks) || input.picks.length === 0) return fail(400, 'Pass picks ([{ company_id, vehicle }]) from the preview, or all: true.')
    const want = new Set((input.picks as any[]).map(p => `${p?.company_id}|${p?.vehicle}`))
    chosen = ps.value.filter(p => want.has(`${p.companyId}|${p.vehicle}`))
    if (chosen.length === 0) return fail(400, 'None of the picks is a token holding of an entity past its cutover on that date.')
  }
  const booked: { companyId: string; vehicle: string; holding: string; delta: number; transactionId: string }[] = []
  const skipped: { companyId: string; vehicle: string; holding: string; reason: string }[] = []
  for (const p of chosen) {
    if (!writes(actor, p.vehicle)) { skipped.push({ ...p, reason: `You cannot change ${p.vehicle}'s books.` }); continue }
    const r = await bookQuoteMark(admin, actor.fundId, actor.userId, p.companyId, p.vehicle, date, opts)
    if (r.booked) booked.push({ ...p, delta: Math.round(r.mark.delta * 100) / 100, transactionId: r.transactionId })
    // "Already carries it at its quoted value" is not a failure on a bulk run: nothing was owed.
    else skipped.push({ ...p, reason: r.reason })
  }
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_token.book_marks', { date, booked: booked.length, skipped: skipped.length, status: opts.status ?? 'posted', via: actor.via })
  return done({ date, booked, skipped })
}
