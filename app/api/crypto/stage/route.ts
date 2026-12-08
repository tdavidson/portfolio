import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { stageEntries } from '@/lib/crypto-wallets/stage'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 300

// POST { date, status?: 'draft' | 'post', fetch_prices?: boolean } — book the wallets' movements up
// to the date and every token holding's mark at its price: staged as drafts (default) or posted.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await stageEntries(who.admin, who.actor, body ?? {}, { deadline: Date.now() + 280_000 }))
}
