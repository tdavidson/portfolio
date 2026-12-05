import { NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { syncWallet } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 120

// POST — read the wallet's new history from its provider now (the daily tick also does this).
export async function POST(_req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await syncWallet(who.admin, who.actor, id))
}
