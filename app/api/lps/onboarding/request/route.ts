import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_relations domain (lib/access/route-domains.ts). The middleware has already checked the grant.
import { assertWriteAccess } from '@/lib/api-helpers'
import { loadLpScope } from '@/lib/access/lp-scope'
import { outcomeResponse } from '@/lib/service-outcome'
import { requestOnboardingItems } from '@/lib/lps/onboarding-service'

/**
 * Ask LPs for what they still owe.
 *
 *   POST { lp_entity_ids?: string[] | 'all', message?: string, preview?: boolean }
 *
 * One email per LP account (their authorized users Cc'd, like every other LP send), listing the
 * outstanding and sent-back items for each of their entities with a link to the portal's
 * Onboarding page. Entities with nothing outstanding are left out; an investor with no portal
 * account is reported as unreachable rather than silently skipped. `preview` returns the exact
 * addresses and the items each would be asked for, without sending.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient() as any
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  const body = await req.json().catch(() => ({}))
  // Only LPs with a position in one of the caller's entities.
  const lp = await loadLpScope(admin, access)
  return outcomeResponse(await requestOnboardingItems(admin, { fundId: access.fundId, userId: user.id, role: access.role }, lp, body ?? {}))
}
