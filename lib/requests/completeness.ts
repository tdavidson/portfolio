// The completeness grid (docs/spec/portfolio-monitoring.md §2): for a quarter, which of each
// company's metrics have arrived, which are waiting in Review, and which are missing. Shared by the
// Asks page (app/api/requests/completeness) and the metric_completeness tool.

import type { SupabaseClient } from '@supabase/supabase-js'
import { metricQuarter } from '@/lib/requests/response-status'

export type CellStatus = 'received' | 'review' | 'missing'

export interface CompletenessCell {
  metric: string
  status: CellStatus
  value?: number | string | null
  /** The email the value came from, when it came from one. */
  sourceEmailId?: string | null
}

export interface CompletenessRow {
  companyId: string
  company: string
  reportingContacts: number
  cells: CompletenessCell[]
  received: number
  missing: number
}

export interface Completeness {
  year: number
  quarter: number
  period: string
  /** Every metric name across the companies, in display order: the grid's columns. */
  metrics: string[]
  rows: CompletenessRow[]
}

/**
 * `companyIds` null = every company (the caller sees every entity). Only active operating companies
 * with metrics switched on are listed.
 */
export async function loadCompleteness(
  admin: SupabaseClient,
  fundId: string,
  period: { year: number; quarter: number },
  companyIds: string[] | null,
): Promise<Completeness> {
  const db = admin as any
  const base = { year: period.year, quarter: period.quarter, period: `Q${period.quarter} ${period.year}` }
  if (companyIds && companyIds.length === 0) return { ...base, metrics: [], rows: [] }

  let companiesQ = db.from('companies').select('id, name, contact_email, metrics_enabled')
    .eq('fund_id', fundId).eq('holding_type', 'company').eq('status', 'active').order('name')
  if (companyIds) companiesQ = companiesQ.in('id', companyIds)
  const { data: companies, error: cErr } = await companiesQ
  if (cErr) throw new Error(`companies read failed: ${cErr.message}`)
  const listed = ((companies ?? []) as { id: string; name: string; contact_email: string[] | null; metrics_enabled?: boolean | null }[])
    .filter(c => c.metrics_enabled !== false)
  if (listed.length === 0) return { ...base, metrics: [], rows: [] }
  const ids = listed.map(c => c.id)

  const [defsRes, valuesRes, reviewsRes] = await Promise.all([
    db.from('metrics').select('id, company_id, name, display_order, is_active').eq('fund_id', fundId).in('company_id', ids).order('display_order'),
    db.from('metric_values').select('metric_id, company_id, value_number, value_text, source_email_id, period_quarter, period_month')
      .eq('fund_id', fundId).eq('period_year', period.year).in('company_id', ids).limit(20000),
    db.from('parsing_reviews').select('metric_id, company_id').eq('fund_id', fundId).is('resolution', null).in('company_id', ids).not('metric_id', 'is', null),
  ])
  if (defsRes.error) throw new Error(`metrics read failed: ${defsRes.error.message}`)
  if (valuesRes.error) throw new Error(`metric values read failed: ${valuesRes.error.message}`)

  const values = new Map<string, { value: number | string | null; sourceEmailId: string | null }>()
  for (const v of (valuesRes.data ?? []) as any[]) {
    if (metricQuarter(v) !== period.quarter) continue
    values.set(v.metric_id, { value: v.value_number ?? v.value_text ?? null, sourceEmailId: v.source_email_id ?? null })
  }
  const inReview = new Set(((reviewsRes.error ? [] : reviewsRes.data) ?? []).map((r: any) => r.metric_id as string))

  const defs = ((defsRes.data ?? []) as { id: string; company_id: string; name: string; is_active: boolean | null }[]).filter(d => d.is_active !== false)
  const metricNames: string[] = []
  for (const d of defs) if (!metricNames.includes(d.name)) metricNames.push(d.name)

  const rows: CompletenessRow[] = listed.map(c => {
    const cells: CompletenessCell[] = defs.filter(d => d.company_id === c.id).map(d => {
      const v = values.get(d.id)
      if (v) return { metric: d.name, status: inReview.has(d.id) ? 'review' : 'received', value: v.value, sourceEmailId: v.sourceEmailId }
      return { metric: d.name, status: inReview.has(d.id) ? 'review' : 'missing' }
    })
    return {
      companyId: c.id,
      company: c.name,
      reportingContacts: (c.contact_email ?? []).filter(e => e?.trim()).length,
      cells,
      received: cells.filter(x => x.status === 'received').length,
      missing: cells.filter(x => x.status === 'missing').length,
    }
  })
  return { ...base, metrics: metricNames, rows }
}
