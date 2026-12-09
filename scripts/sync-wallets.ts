// Read wallet accounts' history from your own machine, without opening the app.
//
// The same sync the Wallets page's Sync button and the daily run do (lib/crypto-wallets), run
// from a terminal. Useful when the history provider refuses the server: Zerion's free plans allow
// only a few free accounts per IP address a day, and a host's shared outgoing IPs can use them up.
// From your own connection the first full read goes through; the daily run then only reads what
// is new.
//
//   npm run wallets:sync                       every wallet account set to sync, in every fund
//   npm run wallets:sync -- --fund "Example Fund I"
//   npm run wallets:sync -- --wallet "Main wallet"     (a label or a wallet id)
//
// Keeps reading each wallet until its history is up to date (at most --rounds calls of 20 pages).
// Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ENCRYPTION_KEY and ZERION_API_KEY
// from .env.local (the key can also be the one saved in the fund's wallet settings). It writes to
// the database those point at.

import { createAdminClient } from '../lib/supabase/admin'
import { systemWalletActor } from '../lib/crypto-wallets/actor'
import { syncWallet } from '../lib/crypto-wallets/service'

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

async function main() {
  for (const v of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) {
    if (!process.env[v]) fail(`${v} is not set. Put it in .env.local.`)
  }
  const admin = createAdminClient() as any
  const fundArg = arg('fund')
  const walletArg = arg('wallet')
  const rounds = Math.max(1, Number(arg('rounds') ?? 25) || 25)

  let fundIds: string[] | null = null
  if (fundArg) {
    const { data, error } = await admin.from('funds').select('id, name')
    if (error) fail(`Could not read funds: ${error.message}`)
    const hit = (data ?? []).filter((f: any) => f.id === fundArg || String(f.name).toLowerCase() === fundArg.toLowerCase())
    if (hit.length === 0) fail(`No fund named "${fundArg}".`)
    fundIds = hit.map((f: any) => f.id)
  }

  let q = admin.from('crypto_wallets').select('id, fund_id, label, chain, provider')
    .eq('active', true).in('provider', ['zerion', 'bitcoin', 'gemini']).is('company_id', null)
  if (fundIds) q = q.in('fund_id', fundIds)
  const { data: wallets, error } = await q
  if (error) fail(`Could not read wallets: ${error.message}`)
  const picked = ((wallets as any[]) ?? []).filter(w => !walletArg || w.id === walletArg || String(w.label ?? '').toLowerCase() === walletArg.toLowerCase())
  if (picked.length === 0) fail('No wallet accounts to sync.')

  let failed = 0
  for (const w of picked) {
    const name = w.label ?? `${w.chain} wallet`
    let added = 0, flagged = 0
    for (let round = 1; round <= rounds; round++) {
      const r = await syncWallet(admin, systemWalletActor(w.fund_id), w.id)
      if (!r.ok) { console.error(`${name}: ${r.error}`); failed++; break }
      added += r.value.added
      flagged += r.value.flagged
      if (r.value.complete) {
        console.log(`${name}: up to date. ${added} rows added (${flagged} set aside as spam), ${r.value.positions} positions read.`)
        break
      }
      console.log(`${name}: ${added} rows so far, still reading...`)
      if (round === rounds) console.log(`${name}: stopped after ${rounds} rounds; run it again to carry on.`)
    }
  }
  process.exit(failed > 0 ? 1 : 0)
}

main().catch(e => fail(e instanceof Error ? e.message : String(e)))
