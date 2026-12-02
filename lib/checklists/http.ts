// The checklist routes' shared start: who is asking, in which fund, with what access. The routes are
// ungated in route-domains.ts because a checklist's area is its record's; lib/checklists checks it.

import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess } from '@/lib/api-helpers'
import { loadGateAccess } from '@/lib/access/request-context'
import type { ChecklistActor } from './index'

export async function checklistRouteContext() {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return { error: gate }
  const access = await loadGateAccess(admin, gate)
  const actor: ChecklistActor = { access, userId: user.id, via: 'web' }
  return { admin, actor }
}
