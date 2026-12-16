import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { createMetric } from '@/lib/metrics/definitions'
import { dbError } from '@/lib/api-error'

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // RLS ensures this company belongs to the user's fund
  const { data: company } = await supabase
    .from('companies')
    .select('id, fund_id')
    .eq('id', params.id)
    .maybeSingle()

  if (!company) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  type MetricRow = {
    id: string; company_id: string; fund_id: string; name: string; slug: string
    description: string | null; unit: string | null; unit_position: string
    value_type: string; reporting_cadence: string; display_order: number
    is_active: boolean; created_at: string
    metric_values: { value_number: number | null; value_text: string | null; period_label: string; created_at: string }[]
  }

  const { data, error } = await supabase
    .from('metrics')
    .select('*, metric_values(value_number, value_text, period_label, created_at)')
    .eq('company_id', params.id)
    .order('display_order') as { data: MetricRow[] | null; error: { message: string } | null }

  if (error) return dbError(error, 'companies-id-metrics')

  const metrics = (data ?? []).map(m => {
    const values = m.metric_values ?? []
    const sorted = [...values].sort((a, b) => b.created_at.localeCompare(a.created_at))
    const latest = sorted[0] ?? null

    const { metric_values: _, ...rest } = m
    return {
      ...rest,
      latestValue: latest ? {
        value_number: latest.value_number,
        value_text: latest.value_text,
        period_label: latest.period_label,
      } : null,
      _valueCount: values.length,
    }
  })

  return NextResponse.json(metrics)
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(createAdminClient(), user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const body = await req.json()

  const admin = createAdminClient()

  const { data: company } = await admin
    .from('companies')
    .select('fund_id')
    .eq('id', params.id)
    .maybeSingle()

  if (!company) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const { data: membership } = await admin
    .from('fund_members')
    .select('id')
    .eq('fund_id', company.fund_id)
    .eq('user_id', user.id)
    .maybeSingle()

  if (!membership) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  // Validation, the slug check and the insert are shared with add_company_metric (lib/metrics/definitions.ts).
  const created = await createMetric(admin, company.fund_id, params.id, {
    name: body?.name, slug: body?.slug, description: body?.description, unit: body?.unit,
    unit_position: body?.unit_position, value_type: body?.value_type, reporting_cadence: body?.reporting_cadence,
    display_order: body?.display_order, currency: body?.currency,
  })
  if (!created.ok) return NextResponse.json({ error: created.error, ...(created.extra ?? {}) }, { status: created.status })
  const data = created.value

  return NextResponse.json(data, { status: 201 })
}
