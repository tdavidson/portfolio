import { NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { importWalletCsv } from '@/lib/crypto-wallets/service'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 60

// POST { csv } — import a CSV of movements (an exchange account, or a chain without a provider).
export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await importWalletCsv(who.admin, who.actor, id, body?.csv))
}
