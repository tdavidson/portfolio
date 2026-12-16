import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { deleteMetric, updateMetric } from '@/lib/metrics/definitions'

async function verifyOwnership(admin: ReturnType<typeof createAdminClient>, metricId: string, userId: string) {
  const { data: metric } = await admin
    .from('metrics')
    .select('id, company_id, fund_id')
    .eq('id', metricId)
    .maybeSingle()

  if (!metric) return null

  const { data: membership } = await admin
    .from('fund_members')
    .select('id')
    .eq('fund_id', metric.fund_id)
    .eq('user_id', userId)
    .maybeSingle()

  if (!membership) return null

  return metric
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(createAdminClient(), user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const admin = createAdminClient()
  const metric = await verifyOwnership(admin, params.id, user.id)
  if (!metric) return NextResponse.json({ error: 'Not found or forbidden' }, { status: 404 })

  const body = await req.json()
  // Shared with update_company_metric (lib/metrics/definitions.ts).
  const updated = await updateMetric(admin, metric, body ?? {})
  if (!updated.ok) return NextResponse.json({ error: updated.error, ...(updated.extra ?? {}) }, { status: updated.status })
  const data = updated.value

  return NextResponse.json(data)
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(createAdminClient(), user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const admin = createAdminClient()
  const metric = await verifyOwnership(admin, params.id, user.id)
  if (!metric) return NextResponse.json({ error: 'Not found or forbidden' }, { status: 404 })

  const force = req.nextUrl.searchParams.get('force') === 'true'
  // Shared with delete_company_metric (lib/metrics/definitions.ts): refused with the value count
  // unless forced, then values, review links and the metric go.
  const deleted = await deleteMetric(admin, params.id, force)
  if (!deleted.ok) return NextResponse.json({ error: deleted.error, ...(deleted.extra ?? {}) }, { status: deleted.status })
  return NextResponse.json({ ok: true })
}
