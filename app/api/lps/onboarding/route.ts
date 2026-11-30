import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_relations domain (lib/access/route-domains.ts). The middleware has already checked the grant.
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { loadLpScope } from '@/lib/access/lp-scope'
import { outcomeResponse } from '@/lib/service-outcome'
import { loadOnboardingChecklist, reviewOnboardingItem, setOnboardingKinds } from '@/lib/lps/onboarding-service'

/**
 * The fund's side of LP onboarding.
 *
 *   GET   → the checklist: every entity in the fund against the fund's required kinds, with each
 *           item's status, document and note; plus the requirement set and whether each entity's
 *           investor has a portal account (an entity with nobody to email cannot upload).
 *   PUT   { kinds: OnboardingKind[] } → set the fund's requirement set.
 *   PATCH { lp_entity_id, kind, status, note?, expires_on?, document_id?, tax? }
 *         → review an item: verify, reject (with a note the LP sees), waive, or put it back to
 *           outstanding. `document_id` attaches a file the fund uploaded on the LP's behalf
 *           (through /api/lps/documents, scoped to that investor) — it must belong to this fund.
 *           Verifying a tax form with `tax` records the partner's tax form in the same step, when
 *           the caller holds tax-reporting write; otherwise the response says it was not recorded.
 *
 * Reads through the service-role client with manual fund scoping, like every LP route. The work is in
 * lib/lps/onboarding-service.ts, which the lp_onboarding tools call too.
 */

export async function GET(): Promise<NextResponse> {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  // Only LPs with a position in one of the caller's entities.
  const lp = await loadLpScope(admin, gate)
  return outcomeResponse(await loadOnboardingChecklist(admin, { fundId: gate.fundId, userId: user.id, role: gate.role }, lp))
}

export async function PUT(req: NextRequest): Promise<NextResponse> {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await setOnboardingKinds(admin, gate.fundId, body ?? {}))
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const body = await req.json().catch(() => ({}))
  const lp = await loadLpScope(admin, gate)
  return outcomeResponse(await reviewOnboardingItem(admin, { fundId: gate.fundId, userId: user.id, role: gate.role }, lp, body ?? {}))
}
