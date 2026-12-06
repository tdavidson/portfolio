import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { bookTokenMarks, previewTokenMarks } from '@/lib/crypto-wallets/marks'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 300

// GET ?date= — the mark each token holding owes on the date, per entity past its cutover; books nothing.
export async function GET(req: NextRequest) {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await previewTokenMarks(who.admin, who.actor, { date: req.nextUrl.searchParams.get('date') || undefined }))
}

// POST { date, picks: [{ company_id, vehicle }] } or { date, all: true } — book those marks.
export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await bookTokenMarks(who.admin, who.actor, body ?? {}))
}
