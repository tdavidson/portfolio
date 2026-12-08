import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { listTokens, updateToken } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// GET ?asOf= — tokens held, with ledger units, the chain's last reading, holding and group.
export async function GET(req: NextRequest) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  const p = req.nextUrl.searchParams
  return outcomeResponse(await listTokens(who.admin, who.actor, {
    as_of: p.get('asOf') || undefined, include_spam: p.get('includeSpam') === 'true', held_only: p.get('all') !== 'true',
  }))
}

// PATCH { id, holding_id?, group_id?, valuation?, status?, notes? }
export async function PATCH(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await updateToken(who.admin, who.actor, body ?? {}))
}
