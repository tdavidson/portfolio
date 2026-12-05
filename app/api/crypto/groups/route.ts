import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { listGroups, saveGroup } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

export async function GET() {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await listGroups(who.admin, who.actor), groups => ({ groups }))
}

// POST { id?, name?, sort_order?, cash_equivalent?, remove? } — create, rename, mark or remove an asset group.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveGroup(who.admin, who.actor, body ?? {}))
}
