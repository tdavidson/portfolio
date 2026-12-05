import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { walletStatement } from '@/lib/crypto-wallets/statement'
import { outcomeResponse } from '@/lib/service-outcome'

// GET ?from=&to= — the wallet's statement: per token, opening units, ins, outs, closing, and the chain's reading.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  const { id } = await params
  const p = req.nextUrl.searchParams
  return outcomeResponse(await walletStatement(who.admin, who.actor, { wallet_id: id, from: p.get('from') || undefined, to: p.get('to') || undefined }))
}
