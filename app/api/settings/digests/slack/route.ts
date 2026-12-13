import { NextResponse } from 'next/server'
import { linkMemberSlack, unlinkMemberSlack } from '@/lib/digest/member-service'
import { digestError, digestMember } from '@/lib/digest/route-helpers'

/** Link the signed-in member to their Slack user, found by their account email. */
export async function POST() {
  const ctx = await digestMember()
  if (ctx instanceof NextResponse) return ctx
  try {
    return NextResponse.json(await linkMemberSlack(ctx.admin, ctx.member))
  } catch (e) {
    return digestError(e, 'link Slack')
  }
}

export async function DELETE() {
  const ctx = await digestMember()
  if (ctx instanceof NextResponse) return ctx
  try {
    await unlinkMemberSlack(ctx.admin, ctx.member)
    return NextResponse.json({ ok: true })
  } catch (e) {
    return digestError(e, 'unlink Slack')
  }
}
