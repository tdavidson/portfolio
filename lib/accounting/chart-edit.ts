// Rename, hide or re-file an existing account on a vehicle's chart. Shared by api/accounting/chart
// (PATCH) and the update_account tool, so both refuse the same things.

import type { SupabaseClient } from '@supabase/supabase-js'
import { categoriesForType, isAccountCategory, accountCategoryName } from '@/lib/lp-templates/taxonomy'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'

/** Body: { id, name?, isActive?, reportingCategory? }. Returns the updated row. */
export async function updateChartAccount(admin: SupabaseClient, fundId: string, vehicleId: string | null, body: any): Promise<Outcome<any>> {
  const id = String(body?.id ?? '')
  if (!id) return fail(400, 'id is required')

  const { data: acct } = await admin
    .from('chart_of_accounts' as any)
    .select('id, lp_entity_id, type')
    .eq('id', id).eq('fund_id', fundId).eq('vehicle_id', vehicleId)
    .maybeSingle()
  if (!acct) return fail(404, 'Account not found on this vehicle')
  // Per-partner capital accounts are DERIVED — created and named by ensureCapitalAccounts from
  // the partner. Renaming one would drift from the partner's name; hiding one would remove that
  // partner from the entry modal, which is how a posting is attributed to them.
  if ((acct as any).lp_entity_id) return fail(400, "A partner's capital account follows the partner — edit the partner instead.")

  const patch: Record<string, unknown> = {}
  if (typeof body?.name === 'string') {
    const name = body.name.trim()
    if (!name) return fail(400, 'A name is required')
    patch.name = name
  }
  if (typeof body?.isActive === 'boolean') patch.is_active = body.isActive
  // The reporting template line the account's postings land on (lib/lp-templates/taxonomy.ts).
  if (body && 'reportingCategory' in body) {
    const category = body.reportingCategory
    if (category === null || category === '') patch.reporting_category = null
    else if (!isAccountCategory(category) || !categoriesForType((acct as any).type).includes(category)) {
      const allowed = categoriesForType((acct as any).type)
      return fail(400, allowed.length
        ? `A ${(acct as any).type} account files under one of: ${allowed.map(accountCategoryName).join(', ')}.`
        : 'Only income and expense accounts have a reporting category.')
    } else patch.reporting_category = category
  }
  if (Object.keys(patch).length === 0) return fail(400, 'Nothing to change')

  const { data, error } = await admin.from('chart_of_accounts' as any)
    .update(patch).eq('id', id).eq('fund_id', fundId).select('*').single()
  if (error) return dbFail(error, 'accounting-chart-update')
  return done(data)
}
