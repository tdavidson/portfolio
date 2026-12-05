import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { listWallets, saveWallet } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// Wallet accounts (lib/crypto-wallets): portfolio domain, investments feature (route-domains.ts).
// Each wallet belongs to one entity and is scoped to the caller's entities in the service.

export async function GET(req: NextRequest) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  const includeInactive = req.nextUrl.searchParams.get('includeInactive') === 'true'
  return outcomeResponse(await listWallets(who.admin, who.actor, { includeInactive }), wallets => ({ wallets }))
}

// POST — add a wallet, or change one (pass id).
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveWallet(who.admin, who.actor, body ?? {}), wallet => ({ wallet }))
}
