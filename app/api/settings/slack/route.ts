import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { removeSlack, saveSlackSettings, slackStatus, SlackSettingsError } from '@/lib/slack/settings'

/**
 * The fund's Slack app (lib/slack). Admin only (route-domains: admin), checked again here because
 * the token it saves sends messages as the fund.
 */
async function adminContext() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const { data: m } = await admin.from('fund_members').select('fund_id, role').eq('user_id', user.id).maybeSingle()
  if (!m || m.role !== 'admin') return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  return { admin, fundId: m.fund_id as string }
}

export async function GET(req: NextRequest) {
  const ctx = await adminContext()
  if (ctx instanceof NextResponse) return ctx
  return NextResponse.json(await slackStatus(ctx.admin, ctx.fundId, new URL(req.url).origin))
}

/** `{ botToken?, signingSecret?, approvalsEnabled?, refresh? }` */
export async function PATCH(req: NextRequest) {
  const ctx = await adminContext()
  if (ctx instanceof NextResponse) return ctx
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  try {
    await saveSlackSettings(ctx.admin, ctx.fundId, {
      botToken: body.botToken, signingSecret: body.signingSecret, approvalsEnabled: body.approvalsEnabled, refresh: body.refresh,
    })
    return NextResponse.json(await slackStatus(ctx.admin, ctx.fundId, new URL(req.url).origin))
  } catch (e) {
    if (e instanceof SlackSettingsError) return NextResponse.json({ error: e.message }, { status: 400 })
    console.error('[slack] settings save failed:', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'Could not save the Slack settings.' }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  const ctx = await adminContext()
  if (ctx instanceof NextResponse) return ctx
  await removeSlack(ctx.admin, ctx.fundId)
  return NextResponse.json(await slackStatus(ctx.admin, ctx.fundId, new URL(req.url).origin))
}
