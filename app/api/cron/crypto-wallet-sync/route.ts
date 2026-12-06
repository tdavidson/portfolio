import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cronAuthDenial } from '@/lib/security/cron-auth'
import { systemWalletActor } from '@/lib/crypto-wallets/actor'
import { syncWallet, walletsDueForSync } from '@/lib/crypto-wallets/service'
import { syncFundQuotes } from '@/lib/portfolio/quote-sync'
import { cadenceDue, parseCadence } from '@/lib/crypto-wallets/cadence'

export const maxDuration = 300

/**
 * Reads each wallet account's new history from its provider (lib/crypto-wallets), then stores
 * yesterday's closing price for every holding priced by a token provider (DefiLlama, CoinGecko),
 * for each fund whose price schedule (fund_settings.token_price_cadence) makes yesterday a pricing
 * day. Prices are stored, never booked: marks are booked after review (lib/crypto-wallets/marks.ts).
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
  const cadenceBy = new Map<string, { cadence: ReturnType<typeof parseCadence>; weekday: number | null }>(
    ((settings as any[]) ?? []).map(s => [s.fund_id, { cadence: parseCadence(s.token_price_cadence), weekday: s.token_price_weekday ?? null }]),
  )
  const funds = feedFunds.filter(id => {
    const c = cadenceBy.get(id) ?? { cadence: 'daily' as const, weekday: null }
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
  return NextResponse.json({ ok: true, wallets: wallets.length, synced, failed, added, pricedFunds: funds.length, pricesStored, priceErrors })
}
