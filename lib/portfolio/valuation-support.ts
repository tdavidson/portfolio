// Valuation support: for an entity and a period end, what stands behind each holding's mark. One row
// per holding still held, with its value and cost, the mark (date and kind, from mark-status.ts), the
// latest figures the company reported at or before the period end and where they came from, the
// round documents on file, and the gaps an auditor would ask about. Read by the Valuation support
// page, its pack (valuation-support-pack.ts) and the valuation_support tool.

import type { AgentToolContext } from '@/lib/accounting/agent-tools'
import { canSeeVehicle } from '@/lib/access/scope'
import { entityScopeFor } from '@/lib/access/entity-scope'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { PORTFOLIO_HANDLERS } from '@/lib/agent/portfolio-tools'
import { loadValuations, METHOD_LABEL, STATUS_LABEL } from './valuations'
import { holdingTypeLabel, loadHoldingMarks, markSourceOf, type MarkTxn } from './mark-status'
import { flagsFor, isRoundDocument, type SupportValuation, markSupported, metricPeriodEnd, quarterStart, type ReportedFigure, type SupportDocument, type ValuationFlag, type ValuationSupport, type ValuationSupportRow, ISO_DATE } from './valuation-support-rules'

export * from './valuation-support-rules'

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------

const MARK_COLUMNS = 'id, company_id, transaction_type, transaction_date, current_share_price, unrealized_value_change, share_price, valuation_change_source, portfolio_group, notes'

function chunks<T>(xs: T[], n = 200): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

/**
 * Valuation support for one entity (or every entity the member sees) at `periodEnd`.
 * Holdings are the ones portfolio_summary values on that date and still held.
 */
export async function loadValuationSupport(
  ctx: AgentToolContext,
  opts: { vehicle?: string | null; periodEnd: string },
): Promise<ValuationSupport> {
  if (!ISO_DATE.test(opts.periodEnd)) throw new Error('period_end must be a date, YYYY-MM-DD.')
  const periodEnd = opts.periodEnd
  const periodStart = quarterStart(periodEnd)
  const vehicle = opts.vehicle?.trim() || undefined
  const vehicleId = vehicle ? await vehicleIdByName(ctx.admin, ctx.fundId, vehicle) : null
  if (vehicle && (!vehicleId || !canSeeVehicle(ctx.access, vehicleId))) throw new Error(`No entity named "${vehicle}".`)

  const summary = await PORTFOLIO_HANDLERS.portfolio_summary(ctx, { vehicle, as_of: periodEnd })
  const held = ((summary.positions as any[]) ?? []).filter(p => p.status !== 'exited' && p.status !== 'written-off')
  const ids = held.map(p => p.companyId as string)
  const scope = await entityScopeFor(ctx.admin, ctx.access)
  const marks = await loadHoldingMarks(ctx.admin, ctx.fundId, ids, {
    access: ctx.access, vehicleNames: scope.vehicleNames, vehicle: vehicle ?? null, vehicleId, asOf: periodEnd,
  })

  const db = ctx.admin as any
  const txns: (MarkTxn & { notes: string | null })[] = []
  const navTxnIds = new Set<string>()
  const metricRows: any[] = []
  const metricDefs: any[] = []
  const docs: any[] = []
  for (const part of chunks(ids)) {
    const [t, n, mv, md, cd] = await Promise.all([
      db.from('investment_transactions').select(MARK_COLUMNS).eq('fund_id', ctx.fundId).in('company_id', part)
        .lte('transaction_date', periodEnd),
      db.from('fund_nav_statements').select('investment_transaction_id').eq('fund_id', ctx.fundId).in('company_id', part)
        .not('investment_transaction_id', 'is', null),
      db.from('metric_values')
        .select('company_id, metric_id, period_label, period_year, period_quarter, period_month, value_number, value_text, source_email_id, is_manually_entered')
        .eq('fund_id', ctx.fundId).in('company_id', part).lte('period_year', Number(periodEnd.slice(0, 4))),
      db.from('metrics').select('id, name, unit, display_order').eq('fund_id', ctx.fundId).in('company_id', part),
      db.from('company_documents').select('id, company_id, filename, file_size, storage_path, created_at, scan_status')
        .eq('fund_id', ctx.fundId).in('company_id', part),
    ])
    for (const r of [t, n, mv, md, cd]) if (r.error) throw new Error(`Valuation support could not be read: ${r.error.message}`)
    txns.push(...(t.data ?? []))
    for (const r of n.data ?? []) navTxnIds.add(r.investment_transaction_id)
    metricRows.push(...(mv.data ?? []))
    metricDefs.push(...(md.data ?? []))
    docs.push(...((cd.data ?? []) as any[]).filter(d => d.scan_status !== 'removed'))
  }

  // Only this entity's (and untagged) transactions, as the marks themselves were scoped.
  const visibleTxns = txns.filter(t => {
    if (vehicle) return t.portfolio_group === vehicle || !t.portfolio_group
    return !t.portfolio_group || scope.vehicleNames === null || scope.vehicleNames.includes(t.portfolio_group)
  })

  const defById = new Map(metricDefs.map(d => [d.id as string, d]))
  const emailIds = new Set<string>()
  const figuresByCompany = new Map<string, ReportedFigure[]>()
  // Latest value per metric at or before the period end.
  const latest = new Map<string, any>()
  for (const v of metricRows) {
    const end = metricPeriodEnd(v)
    if (end > periodEnd) continue
    const key = `${v.company_id}:${v.metric_id}`
    const prev = latest.get(key)
    if (!prev || end > prev._end) latest.set(key, { ...v, _end: end })
  }
  for (const v of Array.from(latest.values())) {
    const def = defById.get(v.metric_id)
    if (!def) continue
    const list = figuresByCompany.get(v.company_id) ?? []
    list.push({
      metric: def.name, unit: def.unit ?? null,
      value: v.value_number != null ? Number(v.value_number) : String(v.value_text ?? ''),
      period: v.period_label, periodEnd: v._end, sourceEmailId: v.source_email_id ?? null, manual: !!v.is_manually_entered,
      ...({ _order: def.display_order ?? 0 } as any),
    })
    figuresByCompany.set(v.company_id, list)
    if (v.source_email_id) emailIds.add(v.source_email_id)
  }

  const emails = new Map<string, { subject: string | null; received_at: string | null }>()
  for (const part of chunks(Array.from(emailIds))) {
    const { data } = await db.from('inbound_emails').select('id, subject, received_at').eq('fund_id', ctx.fundId).in('id', part)
    for (const e of data ?? []) emails.set(e.id, e)
  }

  // Documents: by holding, the period's own (period start to 31 days after the end), and the round ones.
  const evidenceEnd = new Date(Date.parse(`${periodEnd}T00:00:00Z`) + 31 * 86_400_000).toISOString().slice(0, 10)
  const docsByCompany = new Map<string, SupportDocument[]>()
  for (const d of docs) {
    const list = docsByCompany.get(d.company_id) ?? []
    list.push({ id: d.id, filename: d.filename, uploadedAt: String(d.created_at).slice(0, 10), sizeBytes: Number(d.file_size ?? 0), storagePath: d.storage_path ?? null })
    docsByCompany.set(d.company_id, list)
  }

  // Each company's quarterly valuation choice, only at a quarter end (the choice is quarterly).
  const valuationsByCompany = new Map<string, SupportValuation[]>()
  if (/-(03-31|06-30|09-30|12-31)$/.test(periodEnd)) {
    const saved = await loadValuations(ctx, { periodEnd, vehicleId, companyIds: ids })
    for (const v of saved) {
      const list = valuationsByCompany.get(v.companyId) ?? []
      list.push({
        valuationId: v.id, vehicle: v.vehicle, method: v.method, methodLabel: METHOD_LABEL[v.method],
        status: v.status, statusLabel: v.status ? STATUS_LABEL[v.status] : null,
        proposedValue: v.proposedValue, rangeLow: v.rangeLow, rangeHigh: v.rangeHigh, weights: v.weightsText,
        summary: v.summary, memo: v.memo, skillVersion: v.skillVersion, preparedAt: v.preparedAt,
        workbook: v.workbook ? { id: v.workbook.id, filename: v.workbook.filename, uploadedAt: String(v.preparedAt ?? '').slice(0, 10), sizeBytes: 0, storagePath: v.workbook.storagePath } : null,
      })
      valuationsByCompany.set(v.companyId, list)
    }
  }

  const rows: ValuationSupportRow[] = held.map(p => {
    const id = p.companyId as string
    const m = marks.get(id)
    const holdingType = holdingTypeLabel(p.kind)
    const companyDocs = docsByCompany.get(id) ?? []
    const periodDocuments = companyDocs.filter(d => d.uploadedAt >= periodStart && d.uploadedAt <= evidenceEnd)
    const roundDocuments = companyDocs.filter(d => isRoundDocument(d.filename) && d.uploadedAt <= evidenceEnd)
    const own = visibleTxns.filter(t => t.company_id === id)
    const periodMarks = own
      .map(t => ({ t, source: markSourceOf(t, navTxnIds), date: t.transaction_date ? String(t.transaction_date).slice(0, 10) : '' }))
      .filter(x => x.source && x.date >= periodStart && x.date <= periodEnd)
      .map(x => ({
        date: x.date, source: x.source!, note: x.t.notes ?? null,
        change: x.t.unrealized_value_change == null ? null : Number(x.t.unrealized_value_change),
        supported: markSupported(x.source!, x.t.notes ?? null, periodDocuments.length),
      }))
      .sort((a, b) => a.date.localeCompare(b.date))
    const figures = ((figuresByCompany.get(id) ?? []) as (ReportedFigure & { _order: number })[])
      .sort((a, b) => a._order - b._order || a.metric.localeCompare(b.metric))
      .map(({ _order, ...f }) => f)
    const newest = figures.reduce<ReportedFigure | null>((best, f) => (!best || f.periodEnd > best.periodEnd ? f : best), null)
    const sourceEmail = newest?.sourceEmailId ? emails.get(newest.sourceEmailId) : undefined
    const base = {
      holdingType,
      lastMarkDate: m?.lastMarkDate ?? null,
      latestFiguresDate: newest?.periodEnd ?? null,
      lastNavStatementDate: m?.lastNavStatementDate ?? null,
      periodMarks,
      roundDocuments,
    }
    return {
      companyId: id,
      company: p.company,
      fairValue: Number(p.fairValue ?? 0),
      cost: Number(p.cost ?? 0),
      lastMarkSource: m?.lastMarkSource ?? null,
      latestFiguresSource: newest?.sourceEmailId
        ? { emailId: newest.sourceEmailId, subject: sourceEmail?.subject ?? null, receivedAt: sourceEmail?.received_at ?? null }
        : null,
      figures,
      periodDocuments,
      valuations: holdingType === 'company' ? (valuationsByCompany.get(id) ?? []) : [],
      ...base,
      flags: flagsFor({
        ...base,
        firstInvestmentDate: m?.firstInvestmentDate ?? null,
        hasInvestments: own.some(t => t.transaction_type === 'investment'),
      }, periodStart, periodEnd),
    }
  }).sort((a, b) => b.flags.length - a.flags.length || b.fairValue - a.fairValue)

  const byFlag = { stale_figures: 0, mark_before_period: 0, mark_change_unsupported: 0, no_round_document: 0 } as Record<ValuationFlag, number>
  for (const r of rows) for (const f of r.flags) byFlag[f]++
  return {
    vehicle: vehicle ?? 'all',
    periodStart,
    periodEnd,
    rows,
    counts: { holdings: rows.length, flagged: rows.filter(r => r.flags.length > 0).length, byFlag },
  }
}
