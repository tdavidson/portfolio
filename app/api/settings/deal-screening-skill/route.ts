import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import {
  listSkillVersions, loadActiveSkill, saveScreeningSkill, setDefaultDealOwner, turnOffScreeningSkill,
} from '@/lib/deals/screening/service'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * The fund's deal screening skill and default deal owner (Settings → Deal screening). Admins only:
 * the skill runs, and spends the fund's AI budget, on every inbound deal.
 *   GET    → the skill in use, its earlier versions, the default owner.
 *   PUT    → { skillMd, files? } saves a new version; { defaultOwnerId } sets the default owner.
 *   DELETE → stop screening new deals.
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

export async function GET() {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const [skill, versions, settings] = await Promise.all([
    loadActiveSkill(g.admin, g.fundId),
    listSkillVersions(g.admin, g.fundId),
    (g.admin as any).from('fund_settings').select('deal_default_owner_id').eq('fund_id', g.fundId).maybeSingle(),
  ])
  return NextResponse.json({
    skill: skill ? {
      id: skill.id, version: skill.version, name: skill.name, description: skill.description,
      skillMd: skill.skillMd, files: skill.files.map(f => ({ path: f.path, size: f.content.length })),
      hasScripts: skill.hasScripts, createdAt: skill.createdAt,
    } : null,
    versions,
    defaultOwnerId: (settings?.data as any)?.deal_default_owner_id ?? null,
  })
}

export async function PUT(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const body = await req.json().catch(() => ({}))
  if ('defaultOwnerId' in body) {
    const id = typeof body.defaultOwnerId === 'string' && body.defaultOwnerId ? body.defaultOwnerId : null
    return outcomeResponse(await setDefaultDealOwner(g.admin, g.fundId, id))
  }
  if (typeof body.skillMd !== 'string') return NextResponse.json({ error: 'skillMd is required' }, { status: 400 })
  const files = Array.isArray(body.files)
    ? body.files.filter((f: any) => f && typeof f.path === 'string' && typeof f.content === 'string').map((f: any) => ({ path: f.path, content: f.content }))
    : []
  return outcomeResponse(await saveScreeningSkill(g.admin, { fundId: g.fundId, userId: g.userId }, { skillMd: body.skillMd, files }))
}

export async function DELETE() {
  const g = await gate()
  if (g instanceof NextResponse) return g
  return outcomeResponse(await turnOffScreeningSkill(g.admin, g.fundId))
}
