import { NextRequest, NextResponse } from 'next/server'
import { digestOverview, updateMemberDigest } from '@/lib/digest/member-service'
import { isDigestPeriod } from '@/lib/digest/settings'
import { digestError, digestMember } from '@/lib/digest/route-helpers'

/** The signed-in member's daily and weekly digests, the events they may pick, and Slack's state. */
export async function GET() {
  const ctx = await digestMember()
  if (ctx instanceof NextResponse) return ctx
  try {
    return NextResponse.json(await digestOverview(ctx.admin, ctx.member))
  } catch (e) {
    return digestError(e, 'read the digest settings')
  }
}

/** Change one digest: `{ period, enabled?, events?, channels?, weekday? }`. */
export async function PATCH(req: NextRequest) {
  const ctx = await digestMember()
  if (ctx instanceof NextResponse) return ctx
  const body = await req.json().catch(() => null)
  if (!body || !isDigestPeriod(body.period)) return NextResponse.json({ error: 'period must be daily or weekly' }, { status: 400 })
  try {
    const setting = await updateMemberDigest(ctx.admin, ctx.member, body.period, {
      enabled: body.enabled, events: body.events, channels: body.channels, weekday: body.weekday,
    })
    return NextResponse.json({ ok: true, setting })
  } catch (e) {
    return digestError(e, 'save the digest')
  }
}
