import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { cronAuthDenial } from '@/lib/security/cron-auth'
import { systemWalletActor } from '@/lib/crypto-wallets/actor'
import { syncWallet, walletsDueForSync } from '@/lib/crypto-wallets/service'

export const maxDuration = 300

/**
 * Reads each wallet account's new history from its provider (lib/crypto-wallets). Started by the
 * daily /api/cron/tick only when some fund has an on-chain wallet with sync on. A long first history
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
  return NextResponse.json({ ok: true, wallets: wallets.length, synced, failed, added })
}
