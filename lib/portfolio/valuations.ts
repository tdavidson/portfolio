// Quarterly valuations: for each holding, in each entity, at each quarter end, whether it is held at
// the last round (the default) or valued with the portfolio-company-valuation skill; for a valued
// holding, the brief the skill works from, the memo, workbook and proposal it produces, and the
// pending action that stages the mark. The mark is posted only when a person approves that action
// (apply_valuation_mark), as an ordinary mark with the memo behind it.
//
// Rows live in holding_valuations (service role only); every reader and writer here checks the
// caller's entities itself. The pure rules are valuation-rules.ts; the skill is valuation-skill.ts.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccessContext } from '@/lib/access/effective'
import { canSeeVehicle, groupWriteDenial } from '@/lib/access/scope'
import { entityScopeFor } from '@/lib/access/entity-scope'
import { resolveVehicle } from '@/lib/accounting/vehicle-resolver'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { PORTFOLIO_HANDLERS, resolveCompany, executeRecordInvestment } from '@/lib/agent/portfolio-tools'
import { COMPANY_DOCUMENT_BUCKET, MAX_COMPANY_DOCUMENT_BYTES, companyDocumentPath, isCompanyDocumentPath, registerCompanyDocument } from '@/lib/companies/documents'
import { unwrap } from '@/lib/service-outcome'
import { metricPeriodEnd } from './valuation-support-rules'
import {
  assertQuarterEnd, askFor, checkInputs, largeMove, previousQuarterEnd, proposalProblems, valuationStatus, weightsText,
  METHOD_LABEL, VALUATION_METHODS, type MethodWeights, type ValuationChoice, type ValuationMethod, type ValuationStatus,
} from './valuation-rules'
import { inAppWorkflow, valuationSkillVersion } from './valuation-skill'

export * from './valuation-rules'

export const APPLY_VALUATION_MARK = 'apply_valuation_mark'

/** What every function here needs from its caller. */
export interface ValuationCtx {
  admin: SupabaseClient
  fundId: string
  userId: string | null
  access: AccessContext
}

const COLUMNS = 'id, fund_id, company_id, vehicle_id, period_end, method, proposed_value, range_low, range_high, proposed_share_price, prior_value, method_weights, memo, summary, workbook_document_id, skill_version, prepared_by, prepared_at, applied_transaction_id, chosen_by, created_at, updated_at'

export interface HoldingValuation {
  id: string
  companyId: string
  vehicleId: string
  vehicle: string | null
  periodEnd: string
  method: ValuationMethod
  status: ValuationStatus | null
  proposedValue: number | null
  rangeLow: number | null
  rangeHigh: number | null
  proposedSharePrice: number | null
  priorValue: number | null
  weights: MethodWeights | null
  weightsText: string | null
  memo: string | null
  summary: string | null
  workbook: { id: string; filename: string; storagePath: string | null } | null
  skillVersion: string | null
  preparedAt: string | null
  pendingActionId: string | null
  appliedTransactionId: string | null
  updatedAt: string
}

function missingTable(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || /holding_valuations/.test(error.message ?? '') && /does not exist|schema cache/.test(error.message ?? ''))
}

const NEEDS_MIGRATION = 'Quarterly valuations need migration 20261217120000_holding_valuations.sql applied first.'

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))

// ---------------------------------------------------------------------------------------------
// Resolving the holding
// ---------------------------------------------------------------------------------------------

export interface HoldingTarget {
  company: { id: string; name: string; [k: string]: unknown }
  vehicle: { id: string; name: string }
  periodEnd: string
}

/**
 * The company, the entity that holds it and the quarter end. The entity may be left out when the
 * company sits in exactly one of the caller's entities.
 */
export async function resolveHolding(ctx: ValuationCtx, input: { company?: unknown; vehicle?: unknown; period_end?: unknown }): Promise<HoldingTarget> {
  const periodEnd = assertQuarterEnd(input.period_end)
  const company = await resolveCompany(ctx.admin, ctx.fundId, String(input.company ?? '').trim(), ctx.access)
  let requested = typeof input.vehicle === 'string' && input.vehicle.trim() ? input.vehicle.trim() : undefined
  if (!requested) {
    const groups = ((company.portfolio_group as string[] | null) ?? []).filter(Boolean)
    const scope = await entityScopeFor(ctx.admin, ctx.access)
    const mine = scope.vehicleNames === null ? groups : groups.filter(g => scope.vehicleNames!.includes(g))
    if (mine.length !== 1) {
      throw new Error(mine.length === 0
        ? `${company.name} is held by none of your entities. Name the entity (vehicle).`
        : `${company.name} is held by ${mine.join(', ')}. Name the entity (vehicle) to value.`)
    }
    requested = mine[0]
  }
  const name = await resolveVehicle(ctx.admin, ctx.fundId, requested, { access: ctx.access })
  const vehicleId = await vehicleIdByName(ctx.admin, ctx.fundId, name)
  if (!vehicleId || !canSeeVehicle(ctx.access, vehicleId)) throw new Error(`No entity named "${requested}".`)
  return { company, vehicle: { id: vehicleId, name }, periodEnd }
}

async function assertWritable(ctx: ValuationCtx, vehicle: string): Promise<void> {
  const denied = groupWriteDenial((await entityScopeFor(ctx.admin, ctx.access)).writableNames, vehicle)
  if (denied) throw new Error(denied)
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

/** The latest apply_valuation_mark action per valuation row. */
async function pendingFor(admin: SupabaseClient, fundId: string, ids: string[]): Promise<Map<string, { id: string; status: string }>> {
  const out = new Map<string, { id: string; status: string; created: string }>()
  if (ids.length === 0) return out
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await (admin as any).from('pending_actions').select('id, status, args, created_at')
      .eq('fund_id', fundId).eq('action_type', APPLY_VALUATION_MARK).in('args->>valuation_id', ids.slice(i, i + 200))
    if (error) throw new Error(`Staged marks could not be read: ${error.message}`)
    for (const r of (data ?? []) as any[]) {
      const vid = r.args?.valuation_id
      const prev = out.get(vid)
      if (!prev || String(r.created_at) > prev.created) out.set(vid, { id: r.id, status: r.status, created: String(r.created_at) })
    }
  }
  return out
}

async function toValuations(admin: SupabaseClient, fundId: string, rows: any[]): Promise<HoldingValuation[]> {
  const pending = await pendingFor(admin, fundId, rows.map(r => r.id))
  const docIds = rows.map(r => r.workbook_document_id).filter(Boolean)
  const vehicleIds = Array.from(new Set(rows.map(r => r.vehicle_id)))
  const [docs, vehicles] = await Promise.all([
    docIds.length ? (admin as any).from('company_documents').select('id, filename, storage_path').eq('fund_id', fundId).in('id', docIds) : { data: [] },
    vehicleIds.length ? (admin as any).from('fund_vehicles').select('id, name').eq('fund_id', fundId).in('id', vehicleIds) : { data: [] },
  ])
  const docById = new Map(((docs.data ?? []) as any[]).map(d => [d.id, d]))
  const vehicleById = new Map(((vehicles.data ?? []) as any[]).map(v => [v.id, v.name as string]))
  return rows.map(r => {
    const p = pending.get(r.id) ?? null
    const doc = r.workbook_document_id ? docById.get(r.workbook_document_id) : null
    const weights = (r.method_weights ?? null) as MethodWeights | null
    return {
      id: r.id,
      companyId: r.company_id,
      vehicleId: r.vehicle_id,
      vehicle: vehicleById.get(r.vehicle_id) ?? null,
      periodEnd: String(r.period_end).slice(0, 10),
      method: r.method,
      status: r.method === 'valued' ? valuationStatus(r, p?.status ?? null) : null,
      proposedValue: num(r.proposed_value),
      rangeLow: num(r.range_low),
      rangeHigh: num(r.range_high),
      proposedSharePrice: num(r.proposed_share_price),
      priorValue: num(r.prior_value),
      weights,
      weightsText: weightsText(weights),
      memo: r.memo ?? null,
      summary: r.summary ?? null,
      workbook: doc ? { id: doc.id, filename: doc.filename, storagePath: doc.storage_path ?? null } : null,
      skillVersion: r.skill_version ?? null,
      preparedAt: r.prepared_at ?? null,
      pendingActionId: p?.id ?? null,
      appliedTransactionId: r.applied_transaction_id ?? null,
      updatedAt: r.updated_at,
    }
  })
}

/**
 * Every saved choice at a quarter end, for the caller's entities. Absent rows mean held at the last
 * round. Empty (not an error) until the migration is applied, so the support page still loads.
 */
export async function loadValuations(ctx: ValuationCtx, opts: { periodEnd: string; vehicleId?: string | null; companyIds?: string[] }): Promise<HoldingValuation[]> {
  let q = (ctx.admin as any).from('holding_valuations').select(COLUMNS).eq('fund_id', ctx.fundId).eq('period_end', opts.periodEnd)
  if (opts.vehicleId) q = q.eq('vehicle_id', opts.vehicleId)
  if (opts.companyIds) q = q.in('company_id', opts.companyIds.length ? opts.companyIds : ['00000000-0000-0000-0000-000000000000'])
  const { data, error } = await q
  if (missingTable(error)) return []
  if (error) throw new Error(`Valuations could not be read: ${error.message}`)
  const rows = ((data ?? []) as any[]).filter(r => canSeeVehicle(ctx.access, r.vehicle_id))
  return toValuations(ctx.admin, ctx.fundId, rows)
}

async function loadOne(ctx: ValuationCtx, t: { companyId: string; vehicleId: string; periodEnd: string }): Promise<HoldingValuation | null> {
  const { data, error } = await (ctx.admin as any).from('holding_valuations').select(COLUMNS)
    .eq('fund_id', ctx.fundId).eq('company_id', t.companyId).eq('vehicle_id', t.vehicleId).eq('period_end', t.periodEnd).maybeSingle()
  if (missingTable(error)) throw new Error(NEEDS_MIGRATION)
  if (error) throw new Error(`The valuation could not be read: ${error.message}`)
  return data ? (await toValuations(ctx.admin, ctx.fundId, [data]))[0] : null
}

async function loadById(ctx: ValuationCtx, id: string): Promise<HoldingValuation> {
  const { data, error } = await (ctx.admin as any).from('holding_valuations').select(COLUMNS).eq('fund_id', ctx.fundId).eq('id', id).maybeSingle()
  if (missingTable(error)) throw new Error(NEEDS_MIGRATION)
  if (error) throw new Error(`The valuation could not be read: ${error.message}`)
  if (!data || !canSeeVehicle(ctx.access, data.vehicle_id)) throw new Error('No such valuation.')
  return (await toValuations(ctx.admin, ctx.fundId, [data]))[0]
}

/** The holding's fair value in this entity at the quarter end, as the schedule computes it. */
export async function holdingValueAt(ctx: ValuationCtx, companyId: string, vehicle: string, asOf: string): Promise<{ fairValue: number; cost: number } | null> {
  const summary = await PORTFOLIO_HANDLERS.portfolio_summary({ ...ctx, portfolioGroup: '' } as any, { vehicle, as_of: asOf })
  const p = ((summary.positions as any[]) ?? []).find(x => x.companyId === companyId && x.kind === 'company')
  return p ? { fairValue: Number(p.fairValue ?? 0), cost: Number(p.cost ?? 0) } : null
}

// ---------------------------------------------------------------------------------------------
// The choice
// ---------------------------------------------------------------------------------------------

export async function setValuationMethod(ctx: ValuationCtx, input: { company?: unknown; vehicle?: unknown; period_end?: unknown; method?: unknown }) {
  const method = input.method as ValuationMethod
  if (!VALUATION_METHODS.includes(method)) throw new Error('method must be "last_round" (hold at the last round) or "valued" (value it this quarter).')
  const t = await resolveHolding(ctx, input)
  if (t.company.holding_type && t.company.holding_type !== 'company') throw new Error(`${t.company.name} is not an operating company: fund holdings are carried at their NAV and digital assets at their price.`)
  await assertWritable(ctx, t.vehicle.name)
  const existing = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: t.periodEnd })
  if (existing && existing.method !== method) {
    if (existing.status === 'staged') throw new Error(`A valued mark for ${t.company.name} at ${t.periodEnd} is waiting for approval. Reject or withdraw it first.`)
    if (existing.status === 'applied') throw new Error(`The valued mark for ${t.company.name} at ${t.periodEnd} is already posted. Book a new mark instead of changing the method.`)
  }
  const now = new Date().toISOString()
  const { error } = await (ctx.admin as any).from('holding_valuations').upsert({
    fund_id: ctx.fundId, company_id: t.company.id, vehicle_id: t.vehicle.id, period_end: t.periodEnd,
    method, chosen_by: ctx.userId, updated_at: now,
  }, { onConflict: 'fund_id,company_id,vehicle_id,period_end' })
  if (missingTable(error)) throw new Error(NEEDS_MIGRATION)
  if (error) throw new Error(`The choice could not be saved: ${error.message}`)
  const saved = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: t.periodEnd })
  return {
    company: t.company.name, vehicle: t.vehicle.name, period_end: t.periodEnd, method, method_label: METHOD_LABEL[method],
    valuation_id: saved?.id ?? null,
    ...(method === 'valued' && saved?.memo ? { note: 'A memo and proposal saved earlier are kept.' } : {}),
    next: method === 'valued'
      ? 'Call valuation_brief for this holding and quarter, then follow the portfolio-company-valuation skill (valuation_skill).'
      : 'Nothing else to do: the holding is carried at its last round price for this quarter.',
  }
}

// ---------------------------------------------------------------------------------------------
// The brief
// ---------------------------------------------------------------------------------------------

export async function loadValuationBrief(ctx: ValuationCtx, input: { company?: unknown; vehicle?: unknown; period_end?: unknown }) {
  const t = await resolveHolding(ctx, input)
  const db = ctx.admin as any
  const current = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: t.periodEnd })
  const priorEnd = previousQuarterEnd(t.periodEnd)
  const prior = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: priorEnd })

  const [txnsRaw, metricVals, metricDefs, docs, value, priorValue] = await Promise.all([
    PORTFOLIO_HANDLERS.list_investments({ ...ctx, portfolioGroup: '' } as any, { company: t.company.id, vehicle: t.vehicle.name }),
    db.from('metric_values').select('metric_id, period_label, period_year, period_quarter, period_month, value_number, value_text, source_email_id, is_manually_entered')
      .eq('fund_id', ctx.fundId).eq('company_id', t.company.id).lte('period_year', Number(t.periodEnd.slice(0, 4))),
    db.from('metrics').select('id, name, unit, display_order').eq('fund_id', ctx.fundId).eq('company_id', t.company.id),
    db.from('company_documents').select('id, filename, created_at, scan_status').eq('fund_id', ctx.fundId).eq('company_id', t.company.id),
    holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd),
    holdingValueAt(ctx, t.company.id, t.vehicle.name, priorEnd),
  ])
  for (const r of [metricVals, metricDefs, docs]) if (r.error) throw new Error(`The brief could not be read: ${r.error.message}`)

  const txns = ((txnsRaw as any[]) ?? []).filter(x => String(x.transaction_date ?? '') <= t.periodEnd)
  const defById = new Map(((metricDefs.data ?? []) as any[]).map(d => [d.id, d]))
  const figures = ((metricVals.data ?? []) as any[])
    .map(v => ({ v, def: defById.get(v.metric_id), end: metricPeriodEnd(v) }))
    .filter(x => x.def && x.end <= t.periodEnd)
    .sort((a, b) => (a.def.display_order ?? 0) - (b.def.display_order ?? 0) || a.def.name.localeCompare(b.def.name) || b.end.localeCompare(a.end))
  // The last twelve periods of each metric.
  const byMetric = new Map<string, any[]>()
  for (const f of figures) {
    const list = byMetric.get(f.def.name) ?? []
    if (list.length < 12) list.push({ period: f.v.period_label, period_end: f.end, value: f.v.value_number != null ? Number(f.v.value_number) : f.v.value_text, unit: f.def.unit ?? null, source: f.v.is_manually_entered ? 'entered by hand' : f.v.source_email_id ? `company email ${f.v.source_email_id}` : null })
    byMetric.set(f.def.name, list)
  }
  const documents = ((docs.data ?? []) as any[]).filter(d => d.scan_status !== 'removed' && String(d.created_at).slice(0, 10) <= addDays(t.periodEnd, 45))
    .map(d => ({ id: d.id, filename: d.filename, added: String(d.created_at).slice(0, 10) }))

  const investments = txns.filter(x => x.transaction_type === 'investment')
  const priced = txns.filter(x => x.share_price != null && Number(x.share_price) > 0 && (x.transaction_type === 'investment' || x.transaction_type === 'round_info'))
    .map(x => ({ date: String(x.transaction_date).slice(0, 10), sharePrice: Number(x.share_price) }))
    .sort((a, b) => a.date.localeCompare(b.date))
  const sharesHeld = investments.reduce((s, x) => s + Number(x.shares_acquired ?? 0), 0)

  const checks = checkInputs({
    periodEnd: t.periodEnd,
    figures: figures.map(f => ({ metric: f.def.name, periodEnd: f.end })),
    documents: documents.map(d => d.filename),
    pricedRounds: priced,
    sharesHeld,
    costHeld: value?.cost ?? 0,
    hasInvestments: investments.length > 0,
    priorMemo: !!prior?.memo,
  })

  const method = current?.method ?? 'last_round'
  return {
    company: t.company.name,
    vehicle: t.vehicle.name,
    period_end: t.periodEnd,
    method,
    method_label: METHOD_LABEL[method],
    ...(method !== 'valued' ? { warning: `${t.company.name} is held at the last round for ${t.periodEnd}. Set it to be valued (set_valuation_method, method "valued") before preparing a valuation.` } : {}),
    status: current?.status ?? null,
    skill: { name: 'portfolio-company-valuation', version: valuationSkillVersion(), read_with: 'valuation_skill', in_app: inAppWorkflow() },
    profile: {
      stage: t.company.stage ?? null, industry: t.company.industry ?? [], country: t.company.country ?? null,
      founded_year: t.company.founded_year ?? null, website: t.company.website ?? null, overview: t.company.overview ?? null,
      current_update: t.company.current_update ?? null,
    },
    position: {
      fair_value: value?.fairValue ?? null,
      cost: value?.cost ?? null,
      shares_recorded: sharesHeld,
      last_quarter: { period_end: priorEnd, fair_value: priorValue?.fairValue ?? null, method: prior?.method ?? 'last_round', memo: prior?.memo ?? null, summary: prior?.summary ?? null },
      transactions: txns.map(x => ({
        id: x.id, date: x.transaction_date, type: x.transaction_type, round: x.round_name ?? null, security: x.security_type ?? null,
        cost: num(x.investment_cost), shares: num(x.shares_acquired), share_price: num(x.share_price),
        value_change: num(x.unrealized_value_change), current_share_price: num(x.current_share_price),
        round_terms: x.round_terms ?? null, notes: x.notes ?? null,
      })),
    },
    reported_figures: Object.fromEntries(byMetric),
    documents,
    inputs: checks,
    missing_required: checks.filter(c => c.required && c.status !== 'on_hand').map(c => c.key),
    ask: askFor(checks),
    ...(current?.memo ? { saved: { proposed_value: current.proposedValue, range: [current.rangeLow, current.rangeHigh], summary: current.summary, prepared_at: current.preparedAt } } : {}),
    next: method !== 'valued'
      ? 'Set the method to "valued" first, if the person wants it valued this quarter.'
      : checks.some(c => c.required && c.status !== 'on_hand')
        ? 'Ask the person for what is missing (ask), in one message, before building the model. Read the documents listed with read_company_document.'
        : 'Read the documents you need with read_company_document, then build the model and memo as the skill says, and save them with save_valuation.',
  }
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------------------------
// Saving the skill's result
// ---------------------------------------------------------------------------------------------

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

function workbookType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  if (ext === 'xlsx') return XLSX
  if (ext === 'xlsm') return 'application/vnd.ms-excel.sheet.macroEnabled.12'
  if (ext === 'xls') return 'application/vnd.ms-excel'
  if (ext === 'csv') return 'text/csv'
  if (ext === 'ods') return 'application/vnd.oasis.opendocument.spreadsheet'
  throw new Error('The workbook must be a spreadsheet: .xlsx, .xlsm, .xls, .ods or .csv.')
}

/** Store the workbook as a document on the holding; returns its document id. */
async function storeWorkbook(ctx: ValuationCtx, companyId: string, raw: any): Promise<string | null> {
  if (!raw) return null
  const filename = String(raw.filename ?? '').trim().replace(/[\\/]+/g, '-')
  if (!filename) throw new Error('workbook.filename is required.')
  const fileType = workbookType(filename)
  const userId = ctx.userId
  if (!userId) throw new Error('A workbook is stored for a signed-in member; this credential has no user.')
  let storagePath = typeof raw.storage_path === 'string' ? raw.storage_path.trim() : ''
  let size: number | null = null
  if (storagePath) {
    if (!isCompanyDocumentPath(ctx.fundId, companyId, storagePath)) throw new Error("workbook.storage_path is not in this holding's folder. Use the storagePath company_document_upload_url returned.")
  } else if (typeof raw.content_base64 === 'string' && raw.content_base64) {
    const bytes = Buffer.from(raw.content_base64, 'base64')
    if (bytes.length === 0) throw new Error('workbook.content_base64 is empty.')
    if (bytes.length > MAX_COMPANY_DOCUMENT_BYTES) throw new Error('The workbook is over 20 MB. Upload it with company_document_upload_url instead.')
    storagePath = companyDocumentPath(ctx.fundId, companyId, filename)
    const up = await (ctx.admin as any).storage.from(COMPANY_DOCUMENT_BUCKET).upload(storagePath, bytes, { contentType: fileType, upsert: false })
    if (up.error) throw new Error(`The workbook could not be stored: ${up.error.message}`)
    size = bytes.length
  } else {
    throw new Error('workbook needs storage_path (from company_document_upload_url) or content_base64.')
  }
  const out = unwrap(await registerCompanyDocument(ctx.admin, { fundId: ctx.fundId, userId }, companyId, { storagePath, filename, fileType, fileSize: size, via: 'mcp' }))
  return out.documentId
}

export async function saveValuation(ctx: ValuationCtx, input: any) {
  const t = await resolveHolding(ctx, input ?? {})
  await assertWritable(ctx, t.vehicle.name)
  const existing = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: t.periodEnd })
  if (!existing || existing.method !== 'valued') {
    throw new Error(`${t.company.name} is held at the last round for ${t.periodEnd}. Set it to be valued (set_valuation_method, method "valued") first.`)
  }
  if (existing.status === 'staged') throw new Error('A mark from this valuation is waiting for approval. Reject or withdraw it before saving a new one.')
  if (existing.status === 'applied') throw new Error('The mark from this valuation is already posted. Value it again next quarter, or book a correcting mark.')

  const weights = input?.method_weights && typeof input.method_weights === 'object'
    ? Object.fromEntries((['calibration', 'market', 'dcf'] as const).filter(k => input.method_weights[k] != null).map(k => [k, Number(input.method_weights[k])])) as MethodWeights
    : null
  const proposal = {
    proposedValue: Number(input?.proposed_value),
    rangeLow: Number(input?.range_low),
    rangeHigh: Number(input?.range_high),
    proposedSharePrice: num(input?.proposed_share_price),
    weights,
    memo: typeof input?.memo === 'string' ? input.memo : '',
  }
  const problems = proposalProblems(proposal)
  if (problems.length) throw new Error(problems.join(' '))

  const value = await holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd)
  const workbookId = input?.workbook ? await storeWorkbook(ctx, t.company.id, input.workbook) : existing.workbook?.id ?? null
  const now = new Date().toISOString()
  const { error } = await (ctx.admin as any).from('holding_valuations').update({
    proposed_value: proposal.proposedValue,
    range_low: proposal.rangeLow,
    range_high: proposal.rangeHigh,
    proposed_share_price: proposal.proposedSharePrice,
    prior_value: value?.fairValue ?? null,
    method_weights: weights,
    memo: proposal.memo.trim(),
    summary: typeof input?.summary === 'string' && input.summary.trim() ? input.summary.trim().slice(0, 500) : null,
    workbook_document_id: workbookId,
    skill_version: valuationSkillVersion(),
    prepared_by: ctx.userId,
    prepared_at: now,
    updated_at: now,
  }).eq('id', existing.id).eq('fund_id', ctx.fundId)
  if (error) throw new Error(`The valuation could not be saved: ${error.message}`)

  const prior = value?.fairValue ?? null
  return {
    valuation_id: existing.id,
    company: t.company.name,
    vehicle: t.vehicle.name,
    period_end: t.periodEnd,
    proposed_value: proposal.proposedValue,
    range: [proposal.rangeLow, proposal.rangeHigh],
    carried_value: prior,
    change: prior == null ? null : Math.round((proposal.proposedValue - prior) * 100) / 100,
    workbook_saved: !!workbookId,
    ...(workbookId ? {} : { warning: 'No workbook is saved with this valuation. An auditor will want the model; save it with workbook.' }),
    ...(largeMove(prior, proposal.proposedValue) ? { large_move: 'The value moves more than 25% from what is carried. The memo must explain it with specific evidence.' } : {}),
    posted: false,
    next: `Nothing is posted. When the person wants the mark, call propose_valuation_mark with company "${t.company.name}", vehicle "${t.vehicle.name}", ` +
      `period_end "${t.periodEnd}", valuation_id "${existing.id}" and proposed_value ${proposal.proposedValue}. It is staged for their approval.`,
  }
}

// ---------------------------------------------------------------------------------------------
// The staged mark (apply_valuation_mark)
// ---------------------------------------------------------------------------------------------

export interface ApplyMarkInput {
  company: string
  vehicle: string
  period_end: string
  valuation_id: string
  proposed_value: number
}

/** The valuation the action names, checked against what was staged: the value approved is the value shown. */
async function markTarget(ctx: ValuationCtx, input: ApplyMarkInput) {
  const t = await resolveHolding(ctx, input)
  const v = await loadById(ctx, String(input.valuation_id ?? ''))
  if (v.companyId !== t.company.id || v.vehicleId !== t.vehicle.id || v.periodEnd !== t.periodEnd) {
    throw new Error('That valuation is for another holding, entity or quarter.')
  }
  if (v.method !== 'valued') throw new Error(`${t.company.name} is held at the last round for ${t.periodEnd}; there is no valued mark to post.`)
  if (!v.memo || v.proposedValue == null) throw new Error('This valuation has no memo or proposal yet. Save one with save_valuation first.')
  if (v.appliedTransactionId) throw new Error('The mark from this valuation is already posted.')
  if (Math.abs(Number(input.proposed_value) - v.proposedValue) > 0.005) {
    throw new Error(`The valuation now proposes ${v.proposedValue}, not ${input.proposed_value}: it changed after this was staged. Stage it again.`)
  }
  return { t, v }
}

export async function previewApplyValuationMark(ctx: ValuationCtx, input: ApplyMarkInput) {
  const { t, v } = await markTarget(ctx, input)
  await assertWritable(ctx, t.vehicle.name)
  if (v.status === 'staged') throw new Error('A mark from this valuation is already waiting for approval.')
  const value = await holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd)
  const carried = value?.fairValue ?? 0
  const change = Math.round((v.proposedValue! - carried) * 100) / 100
  return {
    summary: `Mark ${t.company.name} in ${t.vehicle.name} at ${v.proposedValue} as of ${t.periodEnd} (now ${carried}, change ${change >= 0 ? '+' : ''}${change}), valued with the memo saved for the quarter.`,
    details: {
      company: t.company.name,
      vehicle: t.vehicle.name,
      period_end: t.periodEnd,
      method: 'Valued (portfolio-company-valuation)',
      carried_value: carried,
      proposed_value: v.proposedValue,
      change,
      range: [v.rangeLow, v.rangeHigh],
      weights: v.weightsText,
      summary: v.summary,
      memo_excerpt: v.memo!.slice(0, 1200),
      workbook: v.workbook?.filename ?? null,
      ...(largeMove(carried, v.proposedValue!) ? { large_move: 'More than 25% from the carried value.' } : {}),
      ledgerEffect: `Posts a journal entry to ${t.vehicle.name}'s ledger for the change in value.`,
    },
  }
}

export async function executeApplyValuationMark(ctx: ValuationCtx & { userId: string }, input: ApplyMarkInput) {
  const { t, v } = await markTarget(ctx, input)
  const before = await holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd)
  const change = Math.round((v.proposedValue! - (before?.fairValue ?? 0)) * 100) / 100
  const note = `Valued at ${t.periodEnd} (portfolio-company-valuation${v.skillVersion ? ` ${v.skillVersion}` : ''}): ` +
    `${v.summary ?? `fair value ${v.proposedValue}, range ${v.rangeLow} to ${v.rangeHigh}`}. Memo and workbook saved with the quarter's valuation support.`
  const { transaction, ledger } = await executeRecordInvestment(ctx, {
    company: t.company.id,
    vehicle: t.vehicle.name,
    transaction_type: 'unrealized_gain_change',
    transaction_date: t.periodEnd,
    unrealized_value_change: change,
    notes: note.slice(0, 1000),
  } as any)
  await (ctx.admin as any).from('holding_valuations')
    .update({ applied_transaction_id: transaction?.id ?? null, updated_at: new Date().toISOString() })
    .eq('id', v.id).eq('fund_id', ctx.fundId)
  const after = await holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd)
  const landed = after ? Math.abs(after.fairValue - v.proposedValue!) <= 1 : false
  return {
    company: t.company.name, vehicle: t.vehicle.name, period_end: t.periodEnd,
    transaction_id: transaction?.id ?? null, change, fair_value: after?.fairValue ?? null, ledger,
    ...(landed ? {} : { note: `The holding now reads ${after?.fairValue ?? 'no value'}, not ${v.proposedValue}: a price recorded on the same date governs it. Check its marks.` }),
  }
}

// ---------------------------------------------------------------------------------------------
// The quarter's choices, holding by holding
// ---------------------------------------------------------------------------------------------


/**
 * Each operating company still held, in each of the caller's entities that holds it, with its
 * method for the quarter (held at the last round when nothing is saved).
 */
export async function listValuationChoices(ctx: ValuationCtx, opts: { vehicle?: string | null; periodEnd: string }): Promise<ValuationChoice[]> {
  const periodEnd = assertQuarterEnd(opts.periodEnd)
  const vehicle = opts.vehicle?.trim() || null
  const vehicleId = vehicle ? await vehicleIdByName(ctx.admin, ctx.fundId, vehicle) : null
  if (vehicle && (!vehicleId || !canSeeVehicle(ctx.access, vehicleId))) throw new Error(`No entity named "${vehicle}".`)
  const summary = await PORTFOLIO_HANDLERS.portfolio_summary({ ...ctx, portfolioGroup: '' } as any, { vehicle: vehicle ?? undefined, as_of: periodEnd })
  const held = ((summary.positions as any[]) ?? []).filter(p => p.kind === 'company' && p.status !== 'exited' && p.status !== 'written-off')
  if (held.length === 0) return []
  const ids = held.map(p => p.companyId as string)
  const db = ctx.admin as any
  const [companies, vehicles] = await Promise.all([
    db.from('companies').select('id, portfolio_group').eq('fund_id', ctx.fundId).in('id', ids),
    db.from('fund_vehicles').select('id, name').eq('fund_id', ctx.fundId),
  ])
  const scope = await entityScopeFor(ctx.admin, ctx.access)
  const groupsById = new Map(((companies.data ?? []) as any[]).map(c => [c.id, ((c.portfolio_group as string[] | null) ?? []).filter(Boolean)]))
  const idByName = new Map(((vehicles.data ?? []) as any[]).map(v => [v.name as string, v.id as string]))
  const saved = await loadValuations(ctx, { periodEnd, vehicleId, companyIds: ids })
  const byKey = new Map(saved.map(v => [`${v.companyId}:${v.vehicleId}`, v]))
  const out: ValuationChoice[] = []
  for (const p of held) {
    const groups = vehicle ? [vehicle] : (groupsById.get(p.companyId) ?? []).filter(g => scope.vehicleNames === null || scope.vehicleNames.includes(g))
    for (const g of groups) {
      const vid = idByName.get(g)
      if (!vid || !canSeeVehicle(ctx.access, vid)) continue
      const v = byKey.get(`${p.companyId}:${vid}`)
      const method = v?.method ?? 'last_round'
      out.push({
        companyId: p.companyId, company: p.company, vehicleId: vid, vehicle: g, method, methodLabel: METHOD_LABEL[method],
        status: v?.status ?? null, valuationId: v?.id ?? null, proposedValue: v?.proposedValue ?? null, summary: v?.summary ?? null,
      })
    }
  }
  return out.sort((a, b) => a.company.localeCompare(b.company) || a.vehicle.localeCompare(b.vehicle))
}

/**
 * The in-app Analyst's draft of save_valuation: what approving it saves. It posts nothing; the mark
 * is a second draft (apply_valuation_mark) once the valuation is saved.
 */
export async function previewSaveValuation(ctx: ValuationCtx, input: any) {
  const t = await resolveHolding(ctx, input ?? {})
  await assertWritable(ctx, t.vehicle.name)
  const existing = await loadOne(ctx, { companyId: t.company.id, vehicleId: t.vehicle.id, periodEnd: t.periodEnd })
  if (!existing || existing.method !== 'valued') {
    throw new Error(`${t.company.name} is held at the last round for ${t.periodEnd}. Set it to be valued on the Valuation support page first.`)
  }
  if (existing.status === 'staged' || existing.status === 'applied') throw new Error('A mark from this valuation is already staged or posted.')
  const problems = proposalProblems({
    proposedValue: Number(input?.proposed_value), rangeLow: Number(input?.range_low), rangeHigh: Number(input?.range_high),
    proposedSharePrice: num(input?.proposed_share_price), weights: input?.method_weights ?? null, memo: typeof input?.memo === 'string' ? input.memo : '',
  })
  if (problems.length) throw new Error(problems.join(' '))
  const value = await holdingValueAt(ctx, t.company.id, t.vehicle.name, t.periodEnd)
  return {
    summary: `Save the ${t.periodEnd} valuation of ${t.company.name} in ${t.vehicle.name}: proposed ${input.proposed_value} (range ${input.range_low} to ${input.range_high}), now carried at ${value?.fairValue ?? 0}. Posts nothing.`,
    details: {
      company: t.company.name, vehicle: t.vehicle.name, period_end: t.periodEnd,
      carried_value: value?.fairValue ?? null, proposed_value: Number(input.proposed_value), range: [Number(input.range_low), Number(input.range_high)],
      weights: weightsText(input?.method_weights ?? null), summary: input?.summary ?? null, memo_excerpt: String(input.memo).slice(0, 1200),
      ledgerEffect: 'Books nothing. The mark is staged separately.',
    },
  }
}
