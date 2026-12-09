import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// accounting domain (lib/access/route-domains.ts).
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { parseQbTrialBalance } from '@/lib/accounting/quickbooks/tie-out'
import { loadTieOut } from '@/lib/accounting/quickbooks/tie-out-load'

/**
 * Step 4: our trial balance against QuickBooks', account by account, at one period end.
 *
 * The migration is done when EVERY period ties — not when the import runs without errors.
 *
 * Includes DRAFT entries deliberately: imported entries are drafts until reviewed and bulk
 * posted, so a posted-only trial balance would read zero all the way through the migration
 * and the tie-out would be useless exactly when it is needed. The response says so, and the
 * UI labels it.
 *
 * Compares the ACTUAL book. Transactions the import routed to the tax book (a tax-basis file's
 * K-1 entries, book-routing.ts) are in the QuickBooks trial balance but deliberately not in ours,
 * so the imported tax-book entries are taken out of the QuickBooks side and reported separately
 * as `taxRouted` (compareTrialBalance). Only imported ones: the tax run's own adjustments were
 * never in QuickBooks.
 *
 * POST — { text, asOf, group? }
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  if (typeof body?.text !== 'string' || !body.text.trim()) {
    return NextResponse.json({ error: 'Paste the QuickBooks trial balance first.' }, { status: 400 })
  }
  if (typeof body?.asOf !== 'string') {
    return NextResponse.json({ error: 'asOf (YYYY-MM-DD) is required' }, { status: 400 })
  }

  const group = await resolveGroupOr400(admin, gate, body?.group ?? null)
  if (group instanceof NextResponse) return group
  const vehicleId = await vehicleIdByName(admin, gate.fundId, group)

  const { rows: theirs, errors } = parseQbTrialBalance(body.text)
  if (errors.length > 0) return NextResponse.json({ error: errors.join(' ') }, { status: 400 })

  const result = await loadTieOut(admin, gate.fundId, vehicleId as string, body.asOf, theirs, 'quickbooks')

  return NextResponse.json({
    asOf: body.asOf,
    lines: result.lines,
    ties: result.ties,
    ourTotal: result.ourTotal,
    theirTotal: result.theirTotal,
    taxRouted: result.taxRouted,
    includesDrafts: true,
    taxRoutedEntryCount: result.taxRoutedEntryCount,
    quickBooksOnly: result.sourceOnly,
    openingEntries: result.openingEntries,
    unmappedAccounts: result.unmappedAccounts,
  })
}
