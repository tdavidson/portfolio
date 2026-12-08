// What a pricing day books: the wallets' movements up to the day and every token holding's mark at
// the day's price, staged as draft journal entries for a person to post, or posted straight away.
//
// The daily tick runs this for each fund whose price schedule (cadence.ts) makes yesterday a
// pricing day, after storing that day's prices, unless the fund set token_entry_mode to 'off'.
// It can also be run for any date on demand (the Books tab, crypto_stage_entries).
//
// Movements first, because a mark is struck from the units the holding transactions record:
// classified wallet rows dated up to the day are posted as holding transactions (posting.ts),
// with their entries staged or posted. Rows still to classify are left alone and counted. Then
// each (token holding, entity past its cutover) gets its quoted mark for the day (marks.ts). A
// staged mark replaces any earlier staged mark of the same month that is still a draft
// (quote-marks.ts supersededStagedMarks), so a daily schedule leaves one mark to post per holding
// per month, and every month-end mark stays for that month's close.
//
// Draft entries count as carrying value everywhere a later entry is derived (from-portfolio.ts
// draftTxnPostings), so posting the staged entries together lands the books on units × price.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, type Outcome } from '@/lib/service-outcome'
import { logActivity } from '@/lib/activity'
import { isDate, today, visibleWallets, writesFundWide, type WalletActor } from './service'
import { postLedgerRows } from './posting'
import { bookTokenMarks } from './marks'
import { priceTokensOn } from './prices'

type Admin = SupabaseClient

export interface StageResult {
  date: string
  status: 'draft' | 'posted'
  /** Wallet transactions booked, and the holding transactions they made. */
  movements: { posted: number; transactions: number; notReady: number; problems: string[] }
  marks: { booked: number; skipped: number; problems: string[] }
  prices?: { stored: number; errors: string[] }
}

const NOTHING_OWED = /already carries|Nothing to book|already booked/i

export async function stageEntries(admin: Admin, actor: WalletActor, input: { date?: unknown; status?: unknown; fetch_prices?: unknown }, opts: { deadline?: number } = {}): Promise<Outcome<StageResult>> {
  const date = input.date
  if (!isDate(date)) return fail(400, 'date is required, written YYYY-MM-DD.')
  if (date > today()) return fail(400, 'Entries cannot be booked for a date that has not come yet.')
  const status: 'draft' | 'posted' = input.status === 'post' || input.status === 'posted' ? 'posted' : 'draft'
  if (input.status !== undefined && !['draft', 'post', 'posted'].includes(String(input.status))) return fail(400, 'status must be draft or post.')
  if (!writesFundWide(actor)) return fail(403, 'Staging books every entity, so only someone who can change every entity can run it.')

  const out: StageResult = { date, status, movements: { posted: 0, transactions: 0, notReady: 0, problems: [] }, marks: { booked: 0, skipped: 0, problems: [] } }

  if (input.fetch_prices === true) {
    const p = await priceTokensOn(admin, actor, { date })
    if (!p.ok) return p
    out.prices = { stored: p.value.stored, errors: p.value.errors }
  }

  const wallets = await visibleWallets(admin, actor)
  if (!wallets.ok) return wallets
  for (const w of wallets.value.filter(w => w.active !== false && !w.company_id)) {
    if (opts.deadline && Date.now() > opts.deadline) { out.movements.problems.push('Stopped for time; run it again to finish.'); break }
    const r = await postLedgerRows(admin, actor, { wallet_id: w.id, to: date }, { status })
    if (!r.ok) { out.movements.problems.push(`${w.label ?? 'A wallet'}: ${r.error}`); continue }
    out.movements.posted += r.value.rowsPosted
    out.movements.transactions += r.value.transactions
    out.movements.notReady += r.value.failed.length
    for (const f of r.value.failed.slice(0, 3)) out.movements.problems.push(`${f.walletLabel ?? 'A wallet'}, ${f.date}: ${f.problem}`)
    out.movements.problems.push(...r.value.warnings.slice(0, 3))
  }

  if (!opts.deadline || Date.now() < opts.deadline) {
    const m = await bookTokenMarks(admin, actor, { date, all: true }, { status })
    if (!m.ok) out.marks.problems.push(m.error)
    else {
      out.marks.booked = m.value.booked.length
      const real = m.value.skipped.filter(s => !NOTHING_OWED.test(s.reason))
      out.marks.skipped = real.length
      for (const s of real.slice(0, 5)) out.marks.problems.push(`${s.holding} in ${s.vehicle}: ${s.reason}`)
    }
  } else out.marks.problems.push('Stopped for time before the marks; run it again to finish.')

  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_wallet.stage_entries', {
    date, status, movements: out.movements.posted, marks: out.marks.booked, via: actor.via,
  })
  return done(out)
}
