import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cronAuthDenial } from '@/lib/security/cron-auth'
import { systemWalletActor } from '@/lib/crypto-wallets/actor'
import { syncWallet, walletsDueForSync } from '@/lib/crypto-wallets/service'
import { syncFundQuotes } from '@/lib/portfolio/quote-sync'
import { cadenceDue, parseCadence, parseEntryMode, type EntryMode } from '@/lib/crypto-wallets/cadence'
import { stageEntries } from '@/lib/crypto-wallets/stage'

export const maxDuration = 300

/**
 * Reads each wallet account's new history from its provider (lib/crypto-wallets), then stores
 * yesterday's closing price for every holding priced by a token provider (DefiLlama, CoinGecko),
 * for each fund whose price schedule (fund_settings.token_price_cadence) makes yesterday a pricing
 * day. On that day it also books the wallets' movements up to it and each token holding's mark at
 * its price (lib/crypto-wallets/stage.ts): staged as draft entries to post (the default), posted,
 * or neither, as fund_settings.token_entry_mode says.
 * Started by the daily /api/cron/tick only when some fund has a wallet with sync on or a token
 * price feed. A long first history
 * is read a few pages per run and carries on the next day; errors stay on each wallet
 * (last_sync_error).
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`.
 */
export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied
  const admin = createAdminClient()
  const started = Date.now()
  const wallets = await walletsDueForSync(admin)
  let synced = 0, failed = 0, added = 0
  for (const w of wallets) {
    if (Date.now() - started > 240_000) break // leave the rest for tomorrow
    const r = await syncWallet(admin, systemWalletActor(w.fund_id), w.id, { maxPages: 10 })
    if (r.ok) { synced++; added += r.value.added } else failed++
  }
  // Yesterday has ended in UTC, so its price is a close (quote-providers/crypto.ts).
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  const today = new Date().toISOString().slice(0, 10)
  const { data: feeds } = await (admin as any).from('price_feeds').select('fund_id').in('provider', ['defillama', 'coingecko'])
  const feedFunds = Array.from(new Set(((feeds as any[]) ?? []).map(f => f.fund_id as string)))
  // '*' so a deployment without the cadence migration still reads (every fund then prices daily).
  const { data: settings } = feedFunds.length
    ? await (admin as any).from('fund_settings').select('*').in('fund_id', feedFunds)
    : { data: [] }
  const cadenceBy = new Map<string, { cadence: ReturnType<typeof parseCadence>; weekday: number | null; mode: EntryMode }>(
    ((settings as any[]) ?? []).map(s => [s.fund_id, { cadence: parseCadence(s.token_price_cadence), weekday: s.token_price_weekday ?? null, mode: parseEntryMode(s.token_entry_mode) }]),
  )
  const funds = feedFunds.filter(id => {
    const c = cadenceBy.get(id) ?? { cadence: 'daily' as const, weekday: null, mode: 'draft' as const }
    return cadenceDue(c.cadence, c.weekday, yesterday)
  })
  let pricesStored = 0
  const priceErrors: string[] = []
  for (const fundId of funds) {
    if (Date.now() - started > 280_000) break
    const q = await syncFundQuotes(admin, fundId, today, { asOfDate: yesterday })
    pricesStored += q.stored
    priceErrors.push(...q.errors.slice(0, 3))
  }
  // Then the books for that day, fund by fund. One that runs out of time is finished by running
  // it on demand for the same date (Wallets → Books); staging the same date again books only
  // what is still owed.
  const staged: { fundId: string; movements: number; marks: number; problems: number }[] = []
  for (const fundId of funds) {
    const mode = cadenceBy.get(fundId)?.mode ?? 'draft'
    if (mode === 'off') continue
    if (Date.now() - started > 285_000) break
    const r = await stageEntries(admin, systemWalletActor(fundId), { date: yesterday, status: mode }, { deadline: started + 290_000 })
    if (r.ok) staged.push({ fundId, movements: r.value.movements.posted, marks: r.value.marks.booked, problems: r.value.movements.problems.length + r.value.marks.problems.length })
    else priceErrors.push(r.error)
  }
  return NextResponse.json({ ok: true, wallets: wallets.length, synced, failed, added, pricedFunds: funds.length, pricesStored, priceErrors, staged })
}
