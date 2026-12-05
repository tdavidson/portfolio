import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { composition } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// GET ?asOf=&by=token|group|holding|wallet|chain — what the token portfolio is made of.
export async function GET(req: NextRequest) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  const p = req.nextUrl.searchParams
  return outcomeResponse(await composition(who.admin, who.actor, { as_of: p.get('asOf') || undefined, by: p.get('by') || undefined, compare_to: p.get('compareTo') || undefined }))
}
