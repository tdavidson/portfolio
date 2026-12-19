import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { cronBaseUrl } from '@/lib/cron/kick'
import {
  createIntakeSource, deleteIntakeSource, intakeUrl, lastPostKeys, listIntakeSources, recentIntakeEvents,
  rotateIntakeToken, updateIntakeSource,
} from '@/lib/deals/intake/service'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * Intake webhook sources (Settings → Deal screening → Intake webhooks). Admins only: a source's URL
 * puts deals into the fund, and its deals spend the fund's AI budget.
 *   GET    → the sources, each with its last posts and the keys of the latest one (to map fields from).
 *   POST   → { name, fieldMap?, exclude?, defaultOwnerId? } makes one; { id, action: 'rotate' } gives it a new URL.
 *            Both return the URL once.
 *   PATCH  → { id, name?, fieldMap?, exclude?, defaultOwnerId?, active? }
 *   DELETE → ?id=
 */

async function gate() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const g = await assertAdminAccess(admin, user.id)
  if (g instanceof NextResponse) return g
  return { admin, fundId: g.fundId, userId: user.id }
}

const origin = (req: NextRequest) => cronBaseUrl() ?? req.nextUrl.origin

export async function GET() {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const sources = await listIntakeSources(g.admin, g.fundId)
  const withEvents = await Promise.all(sources.map(async s => ({
    ...s,
    recent: await recentIntakeEvents(g.admin, g.fundId, s.id, 10),
    lastKeys: await lastPostKeys(g.admin, g.fundId, s.id),
  })))
  return NextResponse.json({ sources: withEvents })
}

export async function POST(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const body = await req.json().catch(() => ({}))
  if (body?.action === 'rotate') {
    const out = await rotateIntakeToken(g.admin, g.fundId, String(body.id ?? ''))
    return outcomeResponse(out, v => ({ url: intakeUrl(origin(req), v.token) }))
  }
  const out = await createIntakeSource(g.admin, { fundId: g.fundId, userId: g.userId }, {
    name: String(body?.name ?? ''), fieldMap: body?.fieldMap, exclude: body?.exclude, defaultOwnerId: body?.defaultOwnerId || null,
  })
  return outcomeResponse(out, v => ({ source: v.source, url: intakeUrl(origin(req), v.token) }))
}

export async function PATCH(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await updateIntakeSource(g.admin, g.fundId, String(body?.id ?? ''), {
    name: body?.name,
    fieldMap: body?.fieldMap,
    exclude: body?.exclude,
    defaultOwnerId: body?.defaultOwnerId === undefined ? undefined : (body.defaultOwnerId || null),
    active: body?.active,
  }))
}

export async function DELETE(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  return outcomeResponse(await deleteIntakeSource(g.admin, g.fundId, req.nextUrl.searchParams.get('id') ?? ''))
}
