import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { saveWalletCredentials } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// POST { apiKey, apiSecret } — save a Gemini account's read-only key (both empty removes it). Admins only.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const { id } = await params
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveWalletCredentials(who.admin, who.actor, { wallet_id: id, api_key: body?.apiKey, api_secret: body?.apiSecret }))
}
