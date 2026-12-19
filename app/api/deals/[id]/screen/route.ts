import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { loadActiveSkill, loadDealScreen, queueDealScreen } from '@/lib/deals/screening/service'
import { outcomeResponse } from '@/lib/service-outcome'

/**
 * The deal's screen with the fund's screening skill.
 *   GET  → the latest screen and where the queue stands (the deal page polls it while one runs).
 *   POST → screen it now (again, if it was screened before), on the deal-screen worker.
 * The same calls as the agent tools deals_screen_status and deals_screen.
 */

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const [screen, skill] = await Promise.all([loadDealScreen(admin, gate.fundId, id), loadActiveSkill(admin, gate.fundId)])
  if (!screen) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ...screen, hasSkill: !!skill })
}

export async function POST(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  return outcomeResponse(await queueDealScreen(admin, gate.fundId, id, { door: 'app', requestedBy: user.id, force: true }))
}
