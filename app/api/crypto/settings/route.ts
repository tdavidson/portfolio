import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { saveWalletSettings, walletSettings } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// The wallet history provider's key (admin domain). GET says where the key comes from, never the key.
export async function GET() {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await walletSettings(who.admin, who.actor))
}

// POST { zerion_api_key } — save the key, or clear it with an empty string. Admins only.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveWalletSettings(who.admin, who.actor, body ?? {}))
}
