import { NextRequest, NextResponse } from 'next/server'
import { sendMemberDigestNow } from '@/lib/digest/member-service'
import { isDigestPeriod } from '@/lib/digest/settings'
import { digestError, digestMember } from '@/lib/digest/route-helpers'

export const maxDuration = 120

/** Send the signed-in member their digest now (`{ period }`), to the channels it is set to. Does not count as today's. */
export async function POST(req: NextRequest) {
  const ctx = await digestMember()
  if (ctx instanceof NextResponse) return ctx
  const body = await req.json().catch(() => null)
  if (!body || !isDigestPeriod(body.period)) return NextResponse.json({ error: 'period must be daily or weekly' }, { status: 400 })
  try {
    return NextResponse.json(await sendMemberDigestNow(ctx.admin, ctx.member, body.period))
  } catch (e) {
    return digestError(e, 'send the digest')
  }
}
