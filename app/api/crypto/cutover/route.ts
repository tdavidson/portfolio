import { NextRequest, NextResponse } from 'next/server'
import { walletActorForRequest } from '@/lib/crypto-wallets/actor'
import { applyTokenCutover, getTokenCutovers, previewTokenCutover, undoTokenCutover } from '@/lib/crypto-wallets/cutover'
import { outcomeResponse } from '@/lib/service-outcome'

export const maxDuration = 300

// GET — each entity's cutover. POST { action: 'preview' | 'apply' | 'undo', vehicle, date, sourceCompanyId?, values? }.
export async function GET() {
  const who = await walletActorForRequest('read')
  if (who instanceof NextResponse) return who
  return outcomeResponse(await getTokenCutovers(who.admin, who.actor), cutovers => ({ cutovers }))
}

export async function POST(req: NextRequest) {
  const who = await walletActorForRequest('write')
  if (who instanceof NextResponse) return who
  const body = await req.json().catch(() => ({}))
  const input = {
    vehicle: body?.vehicle, date: body?.date, source_company_id: body?.sourceCompanyId ?? body?.source_company_id,
    values: body?.values, keep_source_marks: body?.keepSourceMarks ?? body?.keep_source_marks,
  }
  if (body?.action === 'apply') return outcomeResponse(await applyTokenCutover(who.admin, who.actor, input))
  if (body?.action === 'undo') return outcomeResponse(await undoTokenCutover(who.admin, who.actor, { vehicle: body?.vehicle }))
  if (body?.action === 'preview' || body?.action === undefined) return outcomeResponse(await previewTokenCutover(who.admin, who.actor, input))
  return NextResponse.json({ error: 'action must be preview, apply or undo.' }, { status: 400 })
}
