import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { verifyWallet } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

// POST { method: 'signed_message' | 'test_transaction' | 'custodian_statement' | null, note? } — record or clear proof of control.
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await verifyWallet(who.admin, who.actor, { wallet_id: id, method: body?.method, note: body?.note }))
}
