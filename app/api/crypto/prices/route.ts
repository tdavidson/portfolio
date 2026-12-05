import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { ensureTokenFeeds, priceTokensOn } from '@/lib/crypto-wallets/prices'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 300

// GET — which token holdings have a price feed (and which would get one).
export async function GET() {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await ensureTokenFeeds(who.admin, who.actor, { dry_run: true }))
}

// POST { action: 'setup' } creates the missing feeds; { action: 'fetch', date } stores prices for a date.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  if (body?.action === 'setup') return outcomeResponse(await ensureTokenFeeds(who.admin, who.actor))
  if (body?.action === 'fetch') return outcomeResponse(await priceTokensOn(who.admin, who.actor, { date: body?.date }))
  return NextResponse.json({ error: 'action must be setup or fetch.' }, { status: 400 })
}
