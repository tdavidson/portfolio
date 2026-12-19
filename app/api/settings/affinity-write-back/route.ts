import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { affinityListFields, listAffinityWrites, loadWriteSettings, saveWriteSettings } from '@/lib/deals/affinity/service'
import { listIntakeSources } from '@/lib/deals/intake/service'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * Affinity write-back settings (Settings → Deal screening → Affinity write-back). Admins only: they
 * decide what screened deals write to the fund's Affinity.
 *   GET            → the settings, the intake sources (for the status per source) and the writes waiting.
 *   GET ?fields=ID → the list's fields, read with the admin's own Affinity key.
 *   PUT            → { enabled?, auto_post?, create_entries?, list_id?, write_note?, field_map?,
 *                      status_field_id?, status_by_source?, owner_field_id?, writer_user_id? }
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

export async function GET(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const listId = Number(req.nextUrl.searchParams.get('fields'))
  if (listId > 0) return outcomeResponse(await affinityListFields(g.admin, g.userId, listId))
  const [settings, sources, waiting] = await Promise.all([
    loadWriteSettings(g.admin, g.fundId),
    listIntakeSources(g.admin, g.fundId),
    listAffinityWrites(g.admin, g.fundId, { status: 'proposed', limit: 50 }),
  ])
  return NextResponse.json({ settings, sources: sources.map(s => ({ id: s.id, name: s.name })), waiting: waiting.length })
}

export async function PUT(req: NextRequest) {
  const g = await gate()
  if (g instanceof NextResponse) return g
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveWriteSettings(g.admin, g.fundId, g.userId, body ?? {}))
}
