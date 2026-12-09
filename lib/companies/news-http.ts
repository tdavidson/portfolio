// The caller's fund and visible companies for the news routes.

import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'

export async function newsCaller() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = createAdminClient()
  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return null
  return { admin, userId: user.id, fundId: scope.access.fundId, companyIds: scope.companyIds }
}

/** The fund's active companies the caller can see, id → name. */
export async function visibleCompanyNames(admin: any, fundId: string, companyIds: string[] | null): Promise<Map<string, string>> {
  let q = admin.from('companies').select('id, name').eq('fund_id', fundId).eq('holding_type', 'company').eq('status', 'active')
  if (companyIds) q = q.in('id', companyIds.length ? companyIds : ['00000000-0000-0000-0000-000000000000'])
  const { data } = await q
  return new Map(((data as { id: string; name: string }[]) ?? []).map(c => [c.id, c.name]))
}
