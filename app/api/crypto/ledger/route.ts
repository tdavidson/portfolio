import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { listLedger, updateLedgerRows } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// GET — the wallet ledger, newest first, filtered. PATCH { ids, classification?, status?, note? }.
export async function GET(req: NextRequest) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  const p = req.nextUrl.searchParams
  const get = (k: string) => p.get(k) || undefined
  return outcomeResponse(await listLedger(who.admin, who.actor, {
    wallet_id: get('walletId'), from: get('from'), to: get('to'), status: get('status'), classification: get('classification'),
    token_id: get('tokenId'), include_spam: p.get('includeSpam') === 'true', limit: Number(p.get('limit') ?? 100), offset: Number(p.get('offset') ?? 0),
  }))
}

export async function PATCH(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await updateLedgerRows(who.admin, who.actor, body ?? {}))
}
