import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { postLedgerRows, previewPosting, unpostLedgerRows } from '@/lib/crypto-wallets/posting'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 300

// POST { action: 'preview' | 'post' | 'unpost', ids? | walletId (+ from, to) } — posting wallet rows to the books.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  const sel = { ids: body?.ids, wallet_id: body?.walletId ?? body?.wallet_id, from: body?.from, to: body?.to }
  if (body?.action === 'post') return outcomeResponse(await postLedgerRows(who.admin, who.actor, sel))
  if (body?.action === 'unpost') return outcomeResponse(await unpostLedgerRows(who.admin, who.actor, sel))
  if (body?.action === 'preview' || body?.action === undefined) return outcomeResponse(await previewPosting(who.admin, who.actor, sel))
  return NextResponse.json({ error: 'action must be preview, post or unpost.' }, { status: 400 })
}
