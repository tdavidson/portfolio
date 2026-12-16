import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'

// A company's KPI metric definitions: add, edit, delete. Shared by POST /api/companies/[id]/metrics,
// PATCH and DELETE /api/metrics/[id], and the add_company_metric, update_company_metric and
// delete_company_metric tools, so a rule added here reaches every door. The caller has already
// resolved the company or metric to the caller's fund.

export const METRIC_VALUE_TYPES = ['number', 'currency', 'percentage', 'text'] as const
export const METRIC_UNIT_POSITIONS = ['prefix', 'suffix'] as const
export const METRIC_CADENCES = ['quarterly', 'monthly', 'annual'] as const

export interface MetricFields {
  name?: string
  slug?: string
  description?: string | null
  unit?: string | null
  unit_position?: string | null
  value_type?: string
  reporting_cadence?: string
  display_order?: number
  is_active?: boolean
  currency?: string | null
}

/** The metric form's own slug rule (components/metric-form.tsx): "Net Burn" → "net_burn". */
export function metricSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
}

function invalidField(f: MetricFields): string | null {
  if (f.value_type !== undefined && !(METRIC_VALUE_TYPES as readonly string[]).includes(f.value_type)) {
    return `Invalid value_type. Must be one of: ${METRIC_VALUE_TYPES.join(', ')}`
  }
  if (f.unit_position !== undefined && f.unit_position !== null && !(METRIC_UNIT_POSITIONS as readonly string[]).includes(f.unit_position)) {
    return `Invalid unit_position. Must be one of: ${METRIC_UNIT_POSITIONS.join(', ')}`
  }
  if (f.reporting_cadence !== undefined && !(METRIC_CADENCES as readonly string[]).includes(f.reporting_cadence)) {
    return `Invalid reporting_cadence. Must be one of: ${METRIC_CADENCES.join(', ')}`
  }
  return null
}

const text = (v: string | null | undefined) => v?.trim() || null

async function slugTaken(admin: SupabaseClient, companyId: string, slug: string, exceptId?: string): Promise<boolean> {
  let q = (admin as any).from('metrics').select('id').eq('company_id', companyId).eq('slug', slug)
  if (exceptId) q = q.neq('id', exceptId)
  const { data } = await q.maybeSingle()
  return !!data
}

export async function createMetric(
  admin: SupabaseClient, fundId: string, companyId: string, f: MetricFields,
): Promise<Outcome<Record<string, unknown>>> {
  if (!f.name?.trim()) return fail(400, 'Name is required')
  if (!f.slug?.trim()) return fail(400, 'Slug is required')
  const bad = invalidField(f)
  if (bad) return fail(400, bad)
  const slug = f.slug.trim()
  if (await slugTaken(admin, companyId, slug)) return fail(409, 'A metric with this slug already exists for this company')

  const { data, error } = await (admin as any)
    .from('metrics')
    .insert({
      company_id: companyId,
      fund_id: fundId,
      name: f.name.trim(),
      slug,
      description: text(f.description),
      unit: text(f.unit),
      unit_position: f.unit_position ?? 'suffix',
      value_type: f.value_type ?? 'number',
      reporting_cadence: f.reporting_cadence ?? 'monthly',
      display_order: f.display_order ?? 0,
      currency: text(f.currency),
      is_active: true,
    })
    .select()
    .single()
  if (error) return dbFail(error, 'companies-id-metrics')
  return done(data)
}

export async function updateMetric(
  admin: SupabaseClient, metric: { id: string; company_id: string }, f: MetricFields,
): Promise<Outcome<Record<string, unknown>>> {
  const bad = invalidField(f)
  if (bad) return fail(400, bad)
  if (f.name !== undefined && !String(f.name ?? '').trim()) return fail(400, 'Name cannot be empty')
  if (f.slug !== undefined) {
    if (!String(f.slug ?? '').trim()) return fail(400, 'Slug cannot be empty')
    if (await slugTaken(admin, metric.company_id, String(f.slug).trim(), metric.id)) return fail(409, 'A metric with this slug already exists for this company')
  }

  const updates: Record<string, unknown> = {}
  if (f.name !== undefined) updates.name = String(f.name).trim()
  if (f.slug !== undefined) updates.slug = String(f.slug).trim()
  if (f.description !== undefined) updates.description = text(f.description)
  if (f.unit !== undefined) updates.unit = text(f.unit)
  if (f.unit_position !== undefined) updates.unit_position = f.unit_position
  if (f.value_type !== undefined) updates.value_type = f.value_type
  if (f.reporting_cadence !== undefined) updates.reporting_cadence = f.reporting_cadence
  if (f.display_order !== undefined) updates.display_order = f.display_order
  if (f.is_active !== undefined) updates.is_active = f.is_active
  if (f.currency !== undefined) updates.currency = text(f.currency)
  if (Object.keys(updates).length === 0) return fail(400, 'Nothing to change')

  const { data, error } = await (admin as any).from('metrics').update(updates).eq('id', metric.id).select().single()
  if (error) return dbFail(error, 'metrics-id')
  return done(data)
}

/**
 * Delete a metric. One with recorded values is refused (409, with the count) unless `force`, which
 * deletes its values too. Review items that named it keep their history with the metric cleared.
 */
export async function deleteMetric(
  admin: SupabaseClient, metricId: string, force: boolean,
): Promise<Outcome<{ ok: true; valuesDeleted: number }>> {
  const { count } = await (admin as any)
    .from('metric_values')
    .select('id', { count: 'exact', head: true })
    .eq('metric_id', metricId)
  const values = count ?? 0
  if (values > 0 && !force) return fail(409, 'Has values', { valueCount: values })

  if (values > 0) await (admin as any).from('metric_values').delete().eq('metric_id', metricId)
  await (admin as any).from('parsing_reviews').update({ metric_id: null }).eq('metric_id', metricId)
  const { error } = await (admin as any).from('metrics').delete().eq('id', metricId)
  if (error) return dbFail(error, 'metrics-id')
  return done({ ok: true as const, valuesDeleted: values })
}
