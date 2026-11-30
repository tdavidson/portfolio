import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_relations domain (lib/access/route-domains.ts) — publishing is what goes OUT to an LP. The
// middleware has already checked the caller's grant for this route + method.
import { assertWriteAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { resolveStatementRequest, statementPeriodBlock } from '@/lib/accounting/lp-statement-publish-review'
// Renders each statement, so this route ships Chromium (lib/pdf-routes.mjs).
import { publishLpStatements } from '@/lib/accounting/lp-statement-publish'
import { outcomeResponse } from '@/lib/service-outcome'

export const runtime = 'nodejs'
// Each statement launches headless Chrome; a vehicle with twenty LPs needs room.
export const maxDuration = 300

// POST — generate a capital account statement PDF per partner, store it in the
// `lp-documents` bucket, and share it with that partner's LP investor so it appears
// in their portal.
//
//   { group?, preset? | start?, end?, lpEntityIds?: string[], basis?: 'fair_value' | 'cost' | 'cash_only', force?: boolean }
//
// Every statement in one publish is on the same basis: the one asked for, else the vehicle's default.
// The same publish runs for a chat's approved publish_lp_statements (lib/accounting/lp-statement-publish.ts).
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  const group = await resolveGroupOr400(admin, gate, body?.group ?? req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group

  const resolved = await resolveStatementRequest(admin, gate.fundId, group, {
    preset: body?.preset, start: body?.start ?? null, end: body?.end ?? null, basis: body?.basis,
  })
  if (!resolved.ok) return outcomeResponse(resolved)
  const { period, basis } = resolved.value

  // REFUSE TO PUBLISH AN UNCLOSED (OR UNAPPROVED) PERIOD, unless `force` asks for an interim
  // statement — which publishLpStatements records in the audit trail, with who asked.
  if (!body?.force) {
    const block = await statementPeriodBlock(admin, gate.fundId, await vehicleIdByName(admin, gate.fundId, group), period)
    if (block) return NextResponse.json({ error: block.message }, { status: 400 })
  }

  return outcomeResponse(await publishLpStatements(admin, { fundId: gate.fundId, group, userId: user.id }, {
    period, basis, lpEntityIds: Array.isArray(body?.lpEntityIds) ? body.lpEntityIds : null, force: !!body?.force,
  }))
}
