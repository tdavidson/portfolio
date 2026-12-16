// Handlers for the PORTFOLIO agent tools. Merged into the same registry the ledger
// tools use, so MCP and REST expose one coherent surface: an agent can ask what the
// fund owns, how it's performing, and who the LPs are — not just what's in the books.
//
// Fund-scoped by design. `vehicle` is a FILTER here, never a required scope: a company
// can be held by more than one vehicle, and portfolio-level questions span all of them.

import { validateInKindLink } from '@/lib/portfolio/in-kind-link'
import { KEYLESS_HANDLERS } from './keyless-tools'
import type { SupabaseClient } from '@supabase/supabase-js'
import { PORTFOLIO_TOOL_MANIFEST, RECORDABLE_TXN_TYPES } from './portfolio-tools-manifest'
import { computeSummary } from '@/lib/investments'
import { draftEntryForTransaction } from '@/lib/accounting/from-portfolio'
import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { getUpdates } from '@/lib/company-updates/analyst'
import type { AccessContext } from '@/lib/access/effective'
import { entityScopeFor, type EntityScope } from '@/lib/access/entity-scope'
import { canSeeVehicle, filterByCompany, groupWriteDenial, scopeCompanyRows, scopeGroups, scopeTransactions, visibleCompanyIds } from '@/lib/access/scope'
import { validateConversionLink } from '@/lib/accounting/conversion-link'
import { ensureVehiclesByName } from '@/lib/accounting/vehicle-id'
import { fetchAllRows } from '@/lib/accounting/load'
import { companyUpdateStatus, reprocessCompanyUpdate, submitCompanyUpdate } from '@/lib/company-updates/submit'
import { rateLimit } from '@/lib/rate-limit'
import { jobRecordId } from './jobs'
import { writeMetricValue } from '@/lib/pending-actions/metric-value'
import { parseMetricPeriod } from '@/lib/metrics/period'
import { createCompany } from '@/lib/companies/create'
import { createCompanyNote } from '@/lib/notes/create'
import { listCompanyNotes } from '@/lib/notes/list'
import { resolveEmailReviews } from '@/lib/review/email-bulk'
import { deleteCompanyNote, editCompanyNote } from '@/lib/notes/edit'
import { clearCompanySummaries, loadCompanySummaries } from '@/lib/companies/summary-store'
import { createMetric, deleteMetric, metricSlug, updateMetric, type MetricFields } from '@/lib/metrics/definitions'
import { EDITABLE_TXN_FIELDS, deleteInvestmentTransaction, updateInvestmentTransaction } from '@/lib/portfolio/transaction-edit'
import { normalizeSecurityType, SECURITY_TYPES } from '@/lib/accounting/soi'
import { unwrap } from '@/lib/service-outcome'
import { documentIdInput, linkDocument } from '@/lib/portfolio/document-links'
import { setRoundTerms } from '@/lib/portfolio/round-terms'
import { formatReportedFigure, recordReportedFigures } from '@/lib/accounting/reported-figures'
import { fundEconomics } from '@/lib/accounting/fund-economics'
import { loadPortfolioSheet } from '@/lib/portfolio/sheet-load'
import { computeFofFromRaw, loadFofRaw } from '@/lib/portfolio/fof-load'
import { valuationStatusOf } from '@/lib/lp-letters/fund-interests'
import type { ValuationStatus } from '@/lib/letter-reconciliation/types'
import { escrowExceedsGross, escrowReceiptError, inKindExceeds } from '@/lib/portfolio/proceeds'
import { loadReviewForAccess, loadReviewQueue, resolveReview } from '@/lib/review/resolve'

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * Resolve a company by id or by name. Agents are given names, not UUIDs, and failing on
 * a name would make every tool unusable in practice — but a name that matches two
 * companies must not silently pick one.
 */
export async function resolveCompany(
  admin: SupabaseClient,
  fundId: string,
  ref: string,
  /** The caller's access: only companies linked to their entities resolve. Required. */
  access: Pick<AccessContext, 'fundId' | 'vehicles'>,
): Promise<any> {
  if (!ref) throw new Error('A company id or name is required')
  const visible = await visibleCompanyIds(admin, access)
  const mine = (c: any) => visible === null || visible.includes(c.id)
  return resolveAnyCompany(admin, fundId, ref, mine, visible)
}

async function resolveAnyCompany(
  admin: SupabaseClient, fundId: string, ref: string, mine: (c: any) => boolean, visible: string[] | null,
): Promise<any> {
  const { data: byId } = await (admin as any)
    .from('companies').select('*').eq('fund_id', fundId).eq('id', ref).maybeSingle()
  if (byId && mine(byId)) return byId

  const { data: byName } = await (admin as any)
    .from('companies').select('*').eq('fund_id', fundId).ilike('name', ref)
  const rows = ((byName as any[]) ?? []).filter(mine)
  if (rows.length === 1) return rows[0]
  if (rows.length > 1) {
    throw new Error(`"${ref}" matches ${rows.length} companies — pass the company id instead.`)
  }

  // Scoped in the query, so a scoped caller still gets five suggestions of their own.
  const { data: fuzzy } = await filterByCompany((admin as any)
    .from('companies').select('id, name').eq('fund_id', fundId).ilike('name', `%${ref}%`), visible, { column: 'id' }).limit(5)
  const near = ((fuzzy as any[]) ?? []).filter(mine).map(c => c.name)
  throw new Error(
    near.length > 0
      ? `No company named "${ref}". Did you mean: ${near.join(', ')}?`
      : `No company named "${ref}" in this fund.`
  )
}

/** A company's transactions, optionally narrowed to one vehicle. */
async function txnsFor(admin: SupabaseClient, fundId: string, companyId: string, vehicle: string | undefined, scope: EntityScope): Promise<any[]> {
  const { data } = await (admin as any)
    .from('investment_transactions').select('*').eq('fund_id', fundId).eq('company_id', companyId)
  // Only the caller's entities' rows (plus company-wide price signals).
  let rows = scopeTransactions((data as any[]) ?? [], scope.vehicleNames)
  if (vehicle) {
    // Untagged pricing rows (a round the fund didn't join, a company-wide mark) re-price
    // the position in EVERY vehicle, so they must survive the filter.
    rows = rows.filter(t => t.portfolio_group === vehicle || !t.portfolio_group)
  }
  return rows
}

/** Companies in the fund, optionally narrowed to a vehicle. `portfolio_group` is text[]. `holdingType`
 *  'fund' lists the fund holdings instead (companies rows too). */
async function companiesIn(admin: SupabaseClient, fundId: string, vehicle: string | undefined, scope: EntityScope, holdingType: 'company' | 'fund' | 'crypto' = 'company'): Promise<any[]> {
  const { data } = await (admin as any).from('companies').select('*').eq('fund_id', fundId).eq('holding_type', holdingType)
  // Only companies linked to the caller's entities, naming only those entities.
  const rows = scopeCompanyRows((data as any[]) ?? [], scope.companyIds)
    .map(c => ({ ...c, portfolio_group: scopeGroups(c.portfolio_group, scope.vehicleNames) }))
  if (!vehicle) return rows
  return rows.filter(c => Array.isArray(c.portfolio_group) && c.portfolio_group.includes(vehicle))
}

export const PORTFOLIO_HANDLERS: Record<string, AgentToolHandler> = {
  ...KEYLESS_HANDLERS,
  // Company Updates retrieval. Fund-scoped in SQL; the company reference resolves through the
  // same resolver as every other portfolio tool so a name never silently picks the wrong company.
  get_updates: async ({ admin, fundId, access }: AgentToolContext, input: any) =>
    getUpdates(
      { admin: admin as any, fundId, resolveCompanyId: async ref => (await resolveCompany(admin, fundId, ref, access)).id, visibleCompanyIds: await visibleCompanyIds(admin, access) },
      input ?? {},
    ),

  // The review queue the update pipeline fills: read and cleared by the Review page's own rules
  // (lib/review/resolve.ts), so what submit_company_update sends for review can be finished in chat.
  review_queue: async ({ admin, access }: AgentToolContext, input: any) =>
    loadReviewQueue(admin, access, { limit: Number(input?.limit) || undefined, emailId: typeof input?.email_id === 'string' && input.email_id ? input.email_id : undefined }),

  resolve_email_reviews: async ({ admin, fundId, access }: AgentToolContext, input: any) =>
    unwrap(await resolveEmailReviews(admin, { fundId, access }, String(input?.email_id ?? ''), String(input?.action ?? ''))),

  resolve_review: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('Resolving a review needs a signed-in member.')
    const review = await loadReviewForAccess(admin, access, String(input?.review_id ?? ''))
    if (!review) throw new Error('No open review with that id among your companies — list them with review_queue.')
    return unwrap(await resolveReview(admin, { fundId, userId, loadAccess: async () => access }, review, {
      resolution: String(input?.resolution ?? ''),
      resolved_value: typeof input?.resolved_value === 'string' ? input.resolved_value : undefined,
      vehicleId: typeof input?.vehicleId === 'string' ? input.vehicleId : undefined,
      edits: input?.edits && typeof input.edits === 'object' ? input.edits : undefined,
    }))
  },

  list_vehicles: async ({ admin, fundId, access }: AgentToolContext) => {
    const { data } = await (admin as any)
      .from('fund_vehicles').select('name, kind, active').eq('fund_id', fundId).order('name')
    const vScope = await entityScopeFor(admin, access)
    return ((data as any[]) ?? []).filter(v => vScope.vehicleNames === null || vScope.vehicleNames.includes(v.name))
      .map(v => ({ vehicle: v.name, kind: v.kind, active: v.active }))
  },

  list_companies: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    let rows = await companiesIn(admin, fundId, input?.vehicle, await entityScopeFor(admin, access))
    if (input?.status) rows = rows.filter(c => c.status === input.status)
    if (input?.q) {
      const q = String(input.q).toLowerCase()
      rows = rows.filter(c =>
        String(c.name ?? '').toLowerCase().includes(q) ||
        (Array.isArray(c.industry) ? c.industry : []).some((i: string) => String(i).toLowerCase().includes(q))
      )
    }
    return rows.map(c => ({
      id: c.id,
      name: c.name,
      stage: c.stage ?? null,
      industry: c.industry ?? [],
      status: c.status,
      vehicles: c.portfolio_group ?? [],
    }))
  },

  company_detail: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const c = await resolveCompany(admin, fundId, input?.company, access)
    const scope = await entityScopeFor(admin, access)
    const txns = await txnsFor(admin, fundId, c.id, input?.vehicle, scope)
    const summary = computeSummary(txns as any, c.status)
    return {
      id: c.id,
      name: c.name,
      stage: c.stage ?? null,
      industry: c.industry ?? [],
      status: c.status,
      vehicles: scopeGroups(c.portfolio_group, scope.vehicleNames),
      overview: c.overview ?? null,
      founders: c.founders ?? null,
      why_invested: c.why_invested ?? null,
      // The page sections its edit dialog turns on and off (update_company sets them).
      page_sections: {
        metrics_enabled: c.metrics_enabled !== false,
        analyst_enabled: c.analyst_enabled !== false,
        price_feed_enabled: c.price_feed_enabled === true,
      },
      summary,
    }
  },

  list_investments: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    if (input?.company) {
      const c = await resolveCompany(admin, fundId, input.company, access)
      return await txnsFor(admin, fundId, c.id, input?.vehicle, await entityScopeFor(admin, access))
    }
    const scope = await entityScopeFor(admin, access)
    let q = (admin as any).from('investment_transactions').select('*').eq('fund_id', fundId)
    if (input?.vehicle) q = q.eq('portfolio_group', input.vehicle)
    const { data } = await q.order('transaction_date', { ascending: true })
    // Only the caller's companies and entities.
    return scopeTransactions(scopeCompanyRows((data as any[]) ?? [], scope.companyIds, 'company_id'), scope.vehicleNames)
  },

  portfolio_summary: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const asOf = input?.as_of ? new Date(`${input.as_of}T00:00:00Z`) : new Date()
    const scope = await entityScopeFor(admin, access)
    const companies = await companiesIn(admin, fundId, input?.vehicle, scope)

    const positions: any[] = []
    for (const c of companies) {
      const txns = await txnsFor(admin, fundId, c.id, input?.vehicle, scope)
      if (txns.length === 0) continue
      const s = computeSummary(txns as any, c.status, asOf)
      const exited = (s.rounds ?? []).reduce((sum: number, rd: any) => sum + Math.abs(rd.costBasisExited ?? 0), 0)
      // `cost` is what is still held — the schedule's cost column, and the base of unrealized
      // gain. The multiple divides by everything ever invested: realized proceeds over remaining
      // cost would count the sold shares' return against none of their cost.
      const invested = r2(s.totalInvested)
      const cost = r2(s.totalInvested - exited)
      const fairValue = r2(s.unrealizedValue)
      if (cost === 0 && fairValue === 0) continue
      positions.push({
        kind: 'company',
        company: c.name,
        companyId: c.id,
        status: c.status,
        stage: c.stage ?? null,
        industry: c.industry ?? [],
        invested,
        cost,
        fairValue,
        unrealized: r2(fairValue - cost),
        realized: r2(s.totalRealized ?? 0),
        moic: invested > 0 ? r2((fairValue + (s.totalRealized ?? 0)) / invested) : null,
      })
    }

    // Fund holdings, beside the companies as on the Portfolio page: their cost and NAV from the
    // schedule of investments (the same sheet the page's fund cards read), plus the commitment.
    // Digital assets too, from the same sheet: the Portfolio page lists them, so this does.
    const [funds, crypto] = await Promise.all([
      companiesIn(admin, fundId, input?.vehicle, scope, 'fund'),
      companiesIn(admin, fundId, input?.vehicle, scope, 'crypto'),
    ])
    if (funds.length + crypto.length > 0) {
      // Only entities the caller can see: portfolio_group is already narrowed to them.
      const vehicles = input?.vehicle ? [input.vehicle] : Array.from(new Set([...funds, ...crypto].flatMap(f => f.portfolio_group as string[])))
      const sheet = vehicles.length > 0
        ? await loadPortfolioSheet(admin, fundId, vehicles, input?.as_of ? { asOf: asOf.toISOString().slice(0, 10) } : {})
        : null
      const byId = new Map(funds.map(f => [f.id as string, f]))
      const marks = funds.length ? await fundMarks(admin, fundId, vehicles, asOf.toISOString().slice(0, 10)) : new Map()
      for (const r of sheet?.funds ?? []) {
        const f = r.companyId ? byId.get(r.companyId) : undefined
        if (!f) continue
        const cost = r2(r.cost)
        const fairValue = r2(r.fairValue)
        if (cost === 0 && fairValue === 0 && r.commitment === 0) continue
        positions.push({
          kind: 'fund',
          company: f.name,
          companyId: f.id,
          status: f.status,
          stage: null,
          industry: f.industry ?? [],
          invested: r2(r.invested),
          cost,
          fairValue,
          unrealized: r2(fairValue - cost),
          realized: r2(r.distributions),
          moic: r.moic == null ? null : r2(r.moic),
          commitment: r2(r.commitment),
          called: r2(r.called),
          unfunded: r2(r.unfunded),
          navAsOf: r.navAsOf,
          // As of `asOf`: the manager's NAV at the latest mark on or before it, the mark's date, the
          // value carried then (NAV at the mark plus cash flows since), and how it is backed.
          ...(marks.get(f.id as string) ?? {}),
        })
      }
      const cryptoById = new Map(crypto.map(c => [c.id as string, c]))
      for (const r of sheet?.crypto ?? []) {
        const c = r.companyId ? cryptoById.get(r.companyId) : undefined
        if (!c) continue
        const cost = r2(r.cost)
        const fairValue = r2(r.fairValue)
        if (cost === 0 && fairValue === 0) continue
        positions.push({
          kind: 'crypto',
          company: c.name,
          companyId: c.id,
          status: c.status,
          stage: null,
          industry: c.industry ?? [],
          invested: r2(r.invested),
          cost,
          fairValue,
          unrealized: r2(fairValue - cost),
          realized: r2(r.distributions),
          moic: r.moic == null ? null : r2(r.moic),
          units: r.units,
          price: r.price,
        })
      }
    }
    positions.sort((a, b) => b.fairValue - a.fairValue)

    const totalInvested = r2(positions.reduce((s, p) => s + p.invested, 0))
    const totalCost = r2(positions.reduce((s, p) => s + p.cost, 0))
    const totalFairValue = r2(positions.reduce((s, p) => s + p.fairValue, 0))
    const totalRealized = r2(positions.reduce((s, p) => s + p.realized, 0))
    for (const p of positions) {
      p.pctOfPortfolio = totalFairValue ? r2((p.fairValue / totalFairValue) * 100) : 0
    }

    return {
      asOf: asOf.toISOString().slice(0, 10),
      vehicle: input?.vehicle ?? 'all',
      positions,
      totals: {
        invested: totalInvested,
        cost: totalCost,
        fairValue: totalFairValue,
        unrealized: r2(totalFairValue - totalCost),
        realized: totalRealized,
        grossMoic: totalInvested > 0 ? r2((totalFairValue + totalRealized) / totalInvested) : null,
      },
    }
  },

  fund_performance: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    // From the books, through the same per-partner resolver as the capital accounts and the ILPA
    // view, so every surface reports the same called, distributed and NAV. This used to sum the
    // latest LP register snapshot instead, which froze the figures at whatever was last imported
    // however current the books were. Only the caller's vehicles.
    const asOf = typeof input?.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.as_of) ? input.as_of : undefined
    const wanted = typeof input?.vehicle === 'string' && input.vehicle.trim() ? input.vehicle.trim().toLowerCase() : null
    const all = await fundEconomics(admin, fundId, asOf)
    return all
      .filter(v => canSeeVehicle(access, v.id))
      .filter(v => !wanted || v.vehicle.toLowerCase() === wanted)
      .map(v => {
        // Net to the LPs: LP-class partners only, so the NAV is after the GP's accrued carry and
        // the multiples match the net LP IRR beside them. The whole fund (every partner, the GP's
        // carry and commitment included) is the gross-of-carry view, reported separately. Mixing
        // the two showed a whole-fund TVPI next to a net LP IRR.
        const f = v.lp
        const w = v.fund
        const called = f.paidIn == null ? null : r2(f.paidIn)
        const ratio = (x: number | null) => x == null ? null : r2(x)
        const money = (x: number | null) => x == null ? null : r2(x)
        return {
          vehicle: v.vehicle,
          basis: v.source === 'ledger'
            ? 'From the books.'
            : v.source === 'mixed'
              ? 'From the books, plus imported balances for partners with no activity in the books.'
              : 'From imported balances: this vehicle has no partner capital in the books.',
          as_of: asOf ?? null,
          ...(v.reported?.length ? {
            reported: v.reported.map(r => ({ label: `${r.metric.toUpperCase()}, ${r.basis}`, value: formatReportedFigure(r as Parameters<typeof formatReportedFigure>[0]), source: r.source, as_of: r.as_of })),
          } : {}),
          committed: r2(f.committed),
          called,
          unfunded: f.uncalled == null ? null : r2(f.uncalled),
          distributed: f.distributions == null ? null : r2(f.distributions),
          nav: f.nav == null ? null : r2(f.nav),
          dpi: ratio(f.dpi), rvpi: ratio(f.rvpi), tvpi: ratio(f.tvpi),
          net_lp_irr: v.lp.irr,
          carry_accrued: r2(v.carryAccrued),
          whole_fund: {
            basis: 'Every partner, the GP included: gross of the GP\'s accrued carry.',
            committed: r2(w.committed),
            called: money(w.paidIn),
            distributed: money(w.distributions),
            nav: money(w.nav),
            dpi: ratio(w.dpi), rvpi: ratio(w.rvpi), tvpi: ratio(w.tvpi),
          },
        }
      })
  },

  company_metrics: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const c = await resolveCompany(admin, fundId, input?.company, access)
    const { data: metrics } = await (admin as any)
      .from('metrics').select('id, name, slug, unit, value_type, reporting_cadence, is_active, display_order').eq('company_id', c.id).order('display_order')
    const ids = ((metrics as any[]) ?? []).map(m => m.id)
    if (ids.length === 0) return { company: c.name, metrics: [] }

    const { data: values } = await (admin as any)
      .from('metric_values')
      .select('metric_id, period_label, period_year, period_quarter, period_month, value_number, value_text')
      .in('metric_id', ids)
      .order('period_year').order('period_quarter', { nullsFirst: true }).order('period_month', { nullsFirst: true })

    return {
      company: c.name,
      metrics: ((metrics as any[]) ?? []).map(m => ({
        id: m.id,
        name: m.name,
        slug: m.slug ?? null,
        unit: m.unit ?? null,
        valueType: m.value_type,
        cadence: m.reporting_cadence,
        active: m.is_active !== false,
        values: ((values as any[]) ?? [])
          .filter(v => v.metric_id === m.id)
          .map(v => ({ period: v.period_label, value: v.value_number ?? v.value_text })),
      })),
    }
  },

  list_lps: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    // Paged: one row per LP per snapshot passes the 1000-row cap quickly, and the rest vanished.
    const data = await fetchAllRows<any>((f, t) => {
      let q = (admin as any)
        .from('lp_investments')
        .select('id, portfolio_group, commitment, paid_in_capital, distributions, nav, dpi, rvpi, tvpi, irr, lp_entities ( entity_name )')
        .eq('fund_id', fundId)
      if (input?.vehicle) q = q.eq('portfolio_group', input.vehicle)
      return q.order('id').range(f, t)
    })
    const lpScope = await entityScopeFor(admin, access)

    return scopeCompanyRows(data, lpScope.vehicleNames, 'portfolio_group').map(r => ({
      partner: r.lp_entities?.entity_name ?? '—',
      vehicle: r.portfolio_group,
      commitment: Number(r.commitment ?? 0),
      paidIn: Number(r.paid_in_capital ?? 0),
      distributions: Number(r.distributions ?? 0),
      nav: Number(r.nav ?? 0),
      dpi: r.dpi == null ? null : Number(r.dpi),
      rvpi: r.rvpi == null ? null : Number(r.rvpi),
      tvpi: r.tvpi == null ? null : Number(r.tvpi),
      irr: r.irr == null ? null : Number(r.irr),
    }))
  },

  record_investment: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) =>
    executeRecordInvestment({ admin, fundId, userId, access }, input),

  submit_company_update: async ({ admin, fundId, userId, access, origin }: AgentToolContext, input: any) =>
    submitCompanyUpdate(
      { admin, fundId, userId, access, origin, resolveCompany: ref => resolveCompany(admin, fundId, ref, access) },
      input,
    ),

  company_update_status: async ({ admin, fundId, access, origin }: AgentToolContext, input: any) =>
    companyUpdateStatus(admin, fundId, jobRecordId('company_update', String(input?.job_id ?? '')), await visibleCompanyIds(admin, access), origin),

  reprocess_company_update: async ({ admin, fundId, userId, access, origin }: AgentToolContext, input: any) => {
    // The same budget as the Emails page's Reprocess button: each run is a full AI read.
    if (userId && await rateLimit({ key: `reprocess:${userId}`, limit: 10, windowSeconds: 300 })) {
      throw new Error('Too many reprocessing runs in the last few minutes. Wait a little and try again.')
    }
    return reprocessCompanyUpdate({ admin, fundId, origin, visibleCompanyIds: await visibleCompanyIds(admin, access) }, input ?? {})
  },

  record_metric_value: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const metric = await resolveMetric(admin, fundId, company.id, String(input?.metric ?? ''))
    const period = parseMetricPeriod(input?.period)
    if (!period) throw new Error(`Couldn't read the period "${input?.period ?? ''}". Use "Q3 2026", "Sep 2026" or "FY2025".`)
    const value = input?.value
    if (value === undefined || value === null || value === '') throw new Error('A value is required.')
    if (metric.value_type !== 'text' && !Number.isFinite(typeof value === 'number' ? value : parseFloat(String(value).replace(/[,$\s]/g, '')))) {
      throw new Error(`${metric.name} takes a number.`)
    }
    const deps = { admin, fundId, userId: userId ?? '', access }
    const result = await writeMetricValue(deps, {
      companyId: company.id,
      metricId: metric.id,
      period_label: period.label,
      period_year: period.year,
      period_quarter: period.quarter,
      period_month: period.month,
      value: metric.value_type === 'text' ? String(value) : (typeof value === 'number' ? value : parseFloat(String(value).replace(/[,$\s]/g, ''))),
      notes: typeof input?.notes === 'string' ? input.notes : undefined,
    })
    return { company: company.name, metric: metric.name, period: period.label, value, ...result }
  },

  create_company: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('Creating a company needs a person behind the credential.')
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : undefined)
    const scope = await entityScopeFor(admin, access)
    const created = await createCompany(admin, {
      fundId,
      userId,
      vehicleNames: scope.writableNames,
      fields: {
        name: String(input?.name ?? ''),
        portfolio_group: list(input?.vehicles) ?? null,
        stage: input?.stage ?? null,
        industry: list(input?.industry) ?? null,
        overview: input?.overview ?? null,
        founders: input?.founders ?? null,
        why_invested: input?.why_invested ?? null,
        contact_email: list(input?.contact_emails)?.map(e => e.toLowerCase()) ?? null,
        aliases: list(input?.aliases) ?? null,
        tags: list(input?.tags) ?? [],
      },
    })
    if (!created.ok) throw new Error(created.error)
    const c = created.company
    return { id: c.id, name: c.name, vehicles: c.portfolio_group ?? [] }
  },

  // The company page's notes (GET /api/companies/[id]/notes), through the same scoped listing.
  company_notes: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('Notes are read as a person: this credential has none behind it.')
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const listed = await listCompanyNotes(admin, { fundId, companyId: company.id, userId, scope: await entityScopeFor(admin, access) })
    if ('error' in listed) throw new Error('Could not read the notes.')
    const limit = Number.isInteger(input?.limit) && input.limit > 0 ? input.limit : null
    const notes = limit ? listed.notes.slice(-limit) : listed.notes
    const vehicleIds = [...new Set(notes.map(n => n.vehicleId).filter((v): v is string => !!v))]
    const { data: vehicles } = vehicleIds.length
      ? await (admin as any).from('fund_vehicles').select('id, name').eq('fund_id', fundId).in('id', vehicleIds)
      : { data: [] }
    const vehicleName = new Map(((vehicles as any[]) ?? []).map(v => [v.id, v.name]))
    return {
      company: company.name,
      total: listed.notes.length,
      notes: notes.map(n => ({
        id: n.id, content: n.content, author: n.userName ?? n.userEmail, authorEmail: n.userEmail,
        createdAt: n.createdAt, edited: n.edited, entity: n.vehicleId ? vehicleName.get(n.vehicleId) ?? null : null,
        mentionedHere: n.companyId !== company.id, read: n.isRead,
      })),
    }
  },

  // Edit and delete a note (lib/notes/edit.ts), the same rules as the company page: only the author
  // edits; the author or an admin deletes; another entity's note is not found.
  edit_company_note: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('Editing a note needs a person behind the credential.')
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const note = unwrap(await editCompanyNote(admin, {
      noteId: String(input?.note_id ?? ''), companyId: company.id, userId, content: input?.content, scope: await entityScopeFor(admin, access),
    }))
    return { company: company.name, note: { id: note.id, content: note.content, edited: note.edited } }
  },

  delete_company_note: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('Deleting a note needs a person behind the credential.')
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    unwrap(await deleteCompanyNote(admin, {
      noteId: String(input?.note_id ?? ''), companyId: company.id, userId, isAdmin: access.role === 'admin', scope: await entityScopeFor(admin, access),
    }))
    return { company: company.name, deleted: String(input?.note_id) }
  },

  // The company page's stored AI summary (lib/companies/summary-store.ts).
  company_summary: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const stored = await loadCompanySummaries(admin, company.id)
    return {
      company: company.name,
      summary: stored.summary,
      period: stored.period_label ?? null,
      generatedAt: stored.generated_at,
      ...(input?.history === true
        ? { history: stored.history.slice(1).map(h => ({ summary: h.summary_text, period: h.period_label, generatedAt: h.created_at })) }
        : { earlier: Math.max(0, stored.history.length - 1) }),
    }
  },

  clear_company_summary: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const { error, cleared } = await clearCompanySummaries(admin, company.id)
    if (error) throw new Error('Could not clear the summaries.')
    return { company: company.name, cleared }
  },

  // Metric definitions (lib/metrics/definitions.ts), the same functions the company page's metric
  // form and its delete call.
  add_company_metric: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const name = String(input?.name ?? '').trim()
    const metric = unwrap(await createMetric(admin, fundId, company.id, {
      ...metricFieldsFrom(input), name, slug: typeof input?.slug === 'string' && input.slug.trim() ? input.slug : metricSlug(name),
    }))
    return { company: company.name, metric }
  },

  update_company_metric: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const found = await resolveMetric(admin, fundId, company.id, String(input?.metric ?? ''))
    const fields = metricFieldsFrom(input)
    if (input?.name !== undefined) fields.name = String(input.name)
    if (input?.slug !== undefined) fields.slug = String(input.slug)
    if (typeof input?.active === 'boolean') fields.is_active = input.active
    const metric = unwrap(await updateMetric(admin, { id: found.id, company_id: company.id }, fields))
    return { company: company.name, metric }
  },

  delete_company_metric: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    const found = await resolveMetric(admin, fundId, company.id, String(input?.metric ?? ''))
    const result = await deleteMetric(admin, found.id, input?.delete_values === true)
    if (!result.ok && result.status === 409) {
      const n = Number(result.extra?.valueCount ?? 0)
      throw new Error(`${found.name} has ${n} recorded value${n === 1 ? '' : 's'}. Send delete_values: true to delete them too, or use update_company_metric with active: false to keep the history.`)
    }
    return { company: company.name, deleted: found.name, ...unwrap(result) }
  },

  add_company_note: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!userId) throw new Error('A note needs a person behind the credential.')
    const company = await resolveCompany(admin, fundId, String(input?.company ?? ''), access)
    let vehicleId: string | null = null
    if (typeof input?.vehicle === 'string' && input.vehicle.trim()) {
      const { data: v } = await (admin as any).from('fund_vehicles').select('id').eq('fund_id', fundId).ilike('name', input.vehicle.trim()).maybeSingle()
      if (!v) throw new Error(`No entity named "${input.vehicle}".`)
      vehicleId = v.id
    }
    const created = await createCompanyNote(admin, {
      scope: await entityScopeFor(admin, access),
      userId,
      company: { id: company.id, fund_id: fundId, name: company.name },
      content: String(input?.content ?? ''),
      vehicleId,
    })
    if (!created.ok) throw new Error(created.error)
    return { id: created.note.id, company: company.name, mentioned: created.mentionedUserIds.length }
  },

  update_investment: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    const { company, transaction_id, vehicle: _vehicle, document_id, ...changes } = input ?? {}
    if (!transaction_id) throw new Error('transaction_id is required (list_investments gives it)')
    const c = await resolveCompany(admin, fundId, company, access)
    // The figure's source document: provenance only, so it is linked on its own and never re-derives the entry.
    const documentId = documentIdInput(document_id)
    if (documentId && typeof documentId === 'object') throw new Error(documentId.error)
    let document: unknown = null
    if (documentId !== undefined) {
      const { data: txn } = await (admin as any).from('investment_transactions').select('portfolio_group')
        .eq('fund_id', fundId).eq('company_id', c.id).eq('id', transaction_id).maybeSingle()
      if (!txn) throw new Error(`No transaction ${transaction_id} on ${c.name}.`)
      const writable = (await entityScopeFor(admin, access)).vehicleNames
      if (writable && !writable.includes(txn.portfolio_group)) throw new Error('That transaction is on an entity you cannot change.')
      document = unwrap(await linkDocument(admin, fundId, 'transaction', String(transaction_id), c.id, documentId as string | null))
      if (Object.keys(changes).length === 0) return { company: c.name, transaction_id, document }
    }
    const editable = new Set<string>(EDITABLE_TXN_FIELDS)
    const unknown = Object.keys(changes).filter(k => !editable.has(k))
    if (unknown.length) throw new Error(`Not an editable field: ${unknown.join(', ')}`)
    if (Object.keys(changes).length === 0) throw new Error('Pass at least one field to change.')
    // An FX revaluation's delta lives in fx_value_change too, as record_investment writes it.
    if (changes.valuation_change_source === 'fx' && changes.fx_value_change == null && changes.unrealized_value_change != null) {
      changes.fx_value_change = changes.unrealized_value_change
    } else if (changes.valuation_change_source != null && changes.valuation_change_source !== 'fx' && !('fx_value_change' in changes)) {
      changes.fx_value_change = null
    }
    const vehicleNames = (await entityScopeFor(admin, access)).vehicleNames
    const updated = unwrap(await updateInvestmentTransaction(admin, { fundId, userId, vehicleNames }, c.id, transaction_id, changes))
    return document ? { ...(updated as object), document } : updated
  },

  set_round_terms: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const { company, transaction_id, ...terms } = input ?? {}
    if (!transaction_id) throw new Error('transaction_id is required (list_investments gives it)')
    const c = await resolveCompany(admin, fundId, company, access)
    const vehicleNames = (await entityScopeFor(admin, access)).vehicleNames
    return { company: c.name, ...unwrap(await setRoundTerms(admin, { fundId, vehicleNames }, c.id, String(transaction_id), terms)) }
  },

  record_fund_figures: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    const vehicleNames = (await entityScopeFor(admin, access)).vehicleNames
    return unwrap(await recordReportedFigures(admin, { fundId, userId: userId ?? null, vehicleNames }, {
      vehicle: input?.vehicle, as_of: input?.as_of, source: input?.source, figures: input?.figures,
    }))
  },

  delete_investment: async ({ admin, fundId, userId, access }: AgentToolContext, input: any) => {
    if (!input?.transaction_id) throw new Error('transaction_id is required (list_investments gives it)')
    const c = await resolveCompany(admin, fundId, input.company, access)
    const vehicleNames = (await entityScopeFor(admin, access)).vehicleNames
    const { ledger } = unwrap(await deleteInvestmentTransaction(admin, { fundId, userId, vehicleNames }, c.id, input.transaction_id))
    return { deleted: input.transaction_id, ledger }
  },
}

/** A company's metric by id, name or slug. */
/** The metric definition fields a tool call may set, in the shape lib/metrics/definitions.ts takes. */
function metricFieldsFrom(input: any): MetricFields {
  const f: MetricFields = {}
  for (const k of ['description', 'unit', 'unit_position', 'value_type', 'reporting_cadence', 'currency'] as const) {
    if (input?.[k] !== undefined) f[k] = input[k] === null ? null as any : String(input[k])
  }
  if (input?.display_order !== undefined) f.display_order = Number(input.display_order)
  return f
}

async function resolveMetric(admin: SupabaseClient, fundId: string, companyId: string, ref: string): Promise<{ id: string; name: string; value_type: string }> {
  if (!ref.trim()) throw new Error('A metric name is required.')
  const { data } = await (admin as any).from('metrics').select('id, name, slug, value_type').eq('fund_id', fundId).eq('company_id', companyId)
  const rows = (data ?? []) as { id: string; name: string; slug: string | null; value_type: string }[]
  const key = ref.trim().toLowerCase()
  const hit = rows.find(m => m.id === ref) ?? rows.find(m => m.name.toLowerCase() === key) ?? rows.find(m => (m.slug ?? '').toLowerCase() === key)
  if (hit) return hit
  const names = rows.map(m => m.name)
  throw new Error(names.length ? `No metric "${ref}" on this company. It tracks: ${names.join(', ')}.` : 'This company has no metrics set up yet.')
}

export interface RecordInvestmentInput {
  company: string
  vehicle?: string
  transaction_type: string
  transaction_date: string
  round_name?: string
  notes?: string
  investment_cost?: number | string | null
  shares_acquired?: number | string | null
  share_price?: number | string | null
  unrealized_value_change?: number | string | null
  current_share_price?: number | string | null
  cost_basis_exited?: number | string | null
  /** GROSS proceeds realized at the exit, escrow included (lib/portfolio/proceeds.ts). */
  proceeds_received?: number | string | null
  /** The part of proceeds_received held back in escrow. */
  proceeds_escrow?: number | string | null
  /** proceeds: part of the gross paid in the buyer's shares. investment: part of the cost paid with securities from an exit. */
  consideration_in_kind?: number | string | null
  valuation_change_source?: string
  original_currency?: string
  fx_rate?: number | string | null
  prior_fx_rate?: number | string | null
  fx_value_change?: number | string | null
  original_position_value?: number | string | null
  /** When set, this priced round CONVERTS a prior SAFE/note transaction — links the two. */
  converts_from_txn_id?: string
  /** investment paid in kind: the proceeds (exit) row whose in-kind consideration paid for it. */
  in_kind_from_txn_id?: string
  /** Accrued note interest that converted into shares (on the converting round). */
  interest_converted?: number | string | null
  security_type?: string | null
  /** Convertible note: annual simple rate as a fraction. The close accrues on this. */
  interest_rate?: number | string | null
  maturity_date?: string | null
  interest_start_date?: string | null
}

/**
 * The one write path for recording a portfolio transaction: insert the row, then derive and post
 * the journal entry it implies. Shared by the MCP/REST `record_investment` handler and the
 * Analyst's pending-action approval, so both behave identically. `userId` may be null (MCP
 * credential contexts); it flows through to the draft's author field.
 */
export async function executeRecordInvestment(
  deps: { admin: SupabaseClient; fundId: string; userId: string | null; access: AccessContext },
  input: RecordInvestmentInput,
): Promise<{ transaction: any; ledger: any }> {
  const { admin, fundId, userId, access } = deps
  const c = await resolveCompany(admin, fundId, input?.company, access)
  // Only into one of the caller's entities (and no company-wide rows from a scoped caller).
  const writeNames = (await entityScopeFor(admin, access)).writableNames
  const denied = groupWriteDenial(writeNames, input?.vehicle ?? null)
  if (denied) throw new Error(denied)
  // A conversion moves its source position: the source must be this company's, and the caller's.
  if (input?.converts_from_txn_id) {
    const linkError = await validateConversionLink(admin, c.id, input.converts_from_txn_id, input.transaction_type, writeNames)
    if (linkError) throw new Error(linkError)
  }

  const VALID: readonly string[] = RECORDABLE_TXN_TYPES
  if (!VALID.includes(input?.transaction_type)) {
    throw new Error(`transaction_type must be one of: ${VALID.join(', ')}`)
  }
  if (!input?.transaction_date) throw new Error('transaction_date is required (YYYY-MM-DD)')

  const num = (v: any) => (v == null || v === '' ? null : Number(v))
  const receiptProblem = escrowReceiptError({ transaction_type: input.transaction_type, proceeds_received: num(input.proceeds_received), proceeds_escrow: num(input.proceeds_escrow), cost_basis_exited: num(input.cost_basis_exited), investment_cost: num(input.investment_cost) })
  if (receiptProblem) throw new Error(receiptProblem)
  // The column is CHECK-constrained, so map aliases ("note", "SAFE") and refuse anything else
  // here rather than letting the insert fail on the constraint.
  let securityType: string | null = null
  if (input.security_type != null && input.security_type !== '') {
    securityType = normalizeSecurityType(input.security_type)
    if (!securityType) throw new Error(`Invalid security_type "${input.security_type}". Must be one of: ${SECURITY_TYPES.join(', ')}`)
  }
  const rate = num(input.interest_rate)
  if (rate != null && !(rate >= 0 && rate < 1)) throw new Error('interest_rate is a fraction: 0.06 for 6%.')
  const escrowProblem = escrowExceedsGross({ transaction_type: input.transaction_type, proceeds_received: num(input.proceeds_received), proceeds_escrow: num(input.proceeds_escrow) })
  if (escrowProblem) throw new Error(escrowProblem)
  const inKindProblem = inKindExceeds({ transaction_type: input.transaction_type, proceeds_received: num(input.proceeds_received), proceeds_escrow: num(input.proceeds_escrow), investment_cost: num(input.investment_cost), consideration_in_kind: num(input.consideration_in_kind) })
  if (inKindProblem) throw new Error(inKindProblem)
  if (input.in_kind_from_txn_id) {
    const linkProblem = await validateInKindLink(admin, {
      fundId, sourceTxnId: input.in_kind_from_txn_id, writeNames,
      receiver: { transaction_type: input.transaction_type, company_id: c.id, portfolio_group: input.vehicle ?? null, consideration_in_kind: num(input.consideration_in_kind), investment_cost: num(input.investment_cost) },
    })
    if (linkProblem) throw new Error(linkProblem)
  }

  // The registry is the source of truth for entity names; a new name is registered before the row
  // that carries it (the company and import routes already do this).
  if (input.vehicle) await ensureVehiclesByName(admin, fundId, [input.vehicle])

  const { data: txn, error } = await (admin as any)
    .from('investment_transactions')
    .insert({
      company_id: c.id,
      fund_id: fundId,
      portfolio_group: input.vehicle ?? null,
      transaction_type: input.transaction_type,
      transaction_date: input.transaction_date,
      round_name: input.round_name ?? null,
      notes: input.notes ?? null,
      investment_cost: num(input.investment_cost),
      shares_acquired: num(input.shares_acquired),
      share_price: num(input.share_price),
      unrealized_value_change: num(input.unrealized_value_change),
      current_share_price: num(input.current_share_price),
      cost_basis_exited: num(input.cost_basis_exited),
      proceeds_received: num(input.proceeds_received),
      proceeds_escrow: num(input.proceeds_escrow) ?? 0,
      consideration_in_kind: num(input.consideration_in_kind) ?? 0,
      valuation_change_source: input.valuation_change_source ?? null,
      original_currency: input.original_currency ?? null,
      fx_rate: num(input.fx_rate),
      prior_fx_rate: num(input.prior_fx_rate),
      // ONLY on an FX row. This used to copy `unrealized_value_change` into `fx_value_change`
      // unconditionally, stamping an FX delta onto every ordinary mark. Downstream filters on
      // `valuation_change_source === 'fx'` masked it, but the data was wrong at rest — and the
      // whole point of separating 1250/4300 from 1200/4200 is that a currency move is not
      // investment performance.
      fx_value_change: input.valuation_change_source === 'fx'
        ? num(input.fx_value_change ?? input.unrealized_value_change)
        : null,
      original_position_value: num(input.original_position_value),
      converts_from_txn_id: input.converts_from_txn_id ?? null,
      in_kind_from_txn_id: input.in_kind_from_txn_id || null,
      interest_converted: num(input.interest_converted) ?? 0,
      security_type: securityType,
      interest_rate: num(input.interest_rate),
      maturity_date: input.maturity_date || null,
      interest_start_date: input.interest_start_date || null,
    })
    .select('*')
    .single()

  if (error) throw new Error(error.message)

  // The point of routing an agent's write through here rather than straight at the
  // table: the ledger hears about it. The write runs only after a human approves it
  // (lib/pending-actions/investment.ts), so it follows the same rule as a human's: the entry is
  // derived and posted, and a bank row links to it later.
  const ledger = await draftEntryForTransaction(admin, fundId, userId, txn, c.name)

  return { transaction: txn, ledger }
}

export const PORTFOLIO_TOOLS = PORTFOLIO_TOOL_MANIFEST

/**
 * Each fund holding's mark as of `asOf`, summed over the entities that hold it: NAV at the latest
 * statement on or before then, that statement's date (the latest across entities), the value carried
 * at `asOf`, and the valuation status (the weakest across entities: mark_only, then prior).
 */
async function fundMarks(admin: any, fundId: string, vehicles: string[], asOf: string) {
  const out = new Map<string, { navAtMark: number | null; markDate: string | null; carryingValue: number; valuationStatus: ValuationStatus }>()
  const rank: Record<ValuationStatus, number> = { mark_only: 0, prior: 1, statement: 2 }
  for (const vehicle of vehicles) {
    const raw = await loadFofRaw(admin, fundId, vehicle).catch(() => null)
    if (!raw) continue
    for (const p of computeFofFromRaw(raw, asOf).positions) {
      if (p.commitment === 0 && p.contributed === 0 && p.carryingValue === 0) continue
      const { status } = valuationStatusOf(raw, p.companyId, asOf)
      const prev = out.get(p.companyId)
      const nav = p.reportedNav == null ? null : p.reportedNav
      out.set(p.companyId, prev ? {
        navAtMark: prev.navAtMark == null && nav == null ? null : r2((prev.navAtMark ?? 0) + (nav ?? 0)),
        markDate: [prev.markDate, p.navAsOf].filter(Boolean).sort().at(-1) ?? null,
        carryingValue: r2(prev.carryingValue + p.carryingValue),
        valuationStatus: rank[status] < rank[prev.valuationStatus] ? status : prev.valuationStatus,
      } : { navAtMark: nav == null ? null : r2(nav), markDate: p.navAsOf, carryingValue: r2(p.carryingValue), valuationStatus: status })
    }
  }
  return out
}
