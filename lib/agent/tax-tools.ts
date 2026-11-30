// Handlers for the TAX tools (tax-tools-manifest.ts). Each calls the function its web route calls.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { hasAccess } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { loadRealizedGains } from '@/lib/accounting/realized-gains-load'
import { recordAudit } from '@/lib/audit/events'
import { closeTaxYear, reopenTaxYear, taxYearState } from '@/lib/tax/year-close'
import { amendK1Package, finalizeK1Package, generateK1Package } from '@/lib/tax/k1-package'
import {
  k1PackageRow,
  listK1Packages,
  loadK1DeliveryPlan,
  loadK1PackageDetail,
  loadStateWorklist,
  loadTaxFormStanding,
} from '@/lib/tax/k1-reads'
import { lpToolScope } from '@/lib/agent/lp-tools'
import { resolveEntity } from '@/lib/agent/lp-record-tools'
import { writeK1Delivery } from '@/lib/tax/k1-delivery-writes'
import { adminOnlyDenial } from '@/lib/access/admin-only'
import { unwrap } from '@/lib/service-outcome'

function taxYearOf(raw: unknown): number {
  const year = Number(raw)
  if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new Error('A four-digit taxYear is required.')
  return year
}

/** The K-1 routes' own check (lib/tax/access.ts): a K-1 holds the GP's carried interest. */
function requireCarryAccess(ctx: AgentToolContext) {
  if (!hasAccess(ctx.access, 'gp_economics', 'read')) {
    throw new Error('K-1s include the carried-interest allocation, which requires GP economics access.')
  }
}

function fail(result: { error: string; blockers?: unknown }): never {
  const err = new Error(result.error) as Error & { blockers?: unknown }
  if (result.blockers) err.message += ` Blockers: ${JSON.stringify(result.blockers)}`
  throw err
}

/** The package a call names: by id (it must be this vehicle's), or this vehicle's latest for taxYear. */
async function resolvePackage(ctx: AgentToolContext, input: any) {
  const vehicleId = await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup)
  if (!vehicleId) throw new Error(`No vehicle named ${ctx.portfolioGroup}.`)
  if (input?.packageId) {
    const pkg = await k1PackageRow(ctx.admin, ctx.fundId, String(input.packageId))
    if (!pkg || pkg.vehicle_id !== vehicleId || !canSeeVehicle(ctx.access, pkg.vehicle_id)) {
      throw new Error(`No K-1 package ${input.packageId} for ${ctx.portfolioGroup}.`)
    }
    return pkg
  }
  if (input?.taxYear === undefined) throw new Error('Pass packageId, or taxYear for the latest package of that year.')
  const year = taxYearOf(input.taxYear)
  const { data } = await (ctx.admin as any)
    .from('k1_packages')
    .select('id, vehicle_id, tax_year, version, status')
    .eq('fund_id', ctx.fundId)
    .eq('vehicle_id', vehicleId)
    .eq('tax_year', year)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (!data) throw new Error(`${ctx.portfolioGroup} has no K-1 package for ${year}. generate_k_one_package makes one.`)
  return data as { id: string; vehicle_id: string | null; tax_year: number; version: number; status: string }
}

export const TAX_HANDLERS: Record<string, AgentToolHandler> = {
  tax_year_status: async ({ admin, fundId, portfolioGroup }, input) => {
    const state = await taxYearState(admin, fundId, portfolioGroup, taxYearOf(input?.taxYear))
    if ('error' in state) fail(state)
    return { vehicle: portfolioGroup, ...state }
  },

  close_tax_year: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const taxYear = taxYearOf(input?.taxYear)
    const result = await closeTaxYear(admin, fundId, portfolioGroup, userId, taxYear)
    if ('error' in result) fail(result)
    return { vehicle: portfolioGroup, taxYear, closed: true }
  },

  reopen_tax_year: async ({ admin, fundId, portfolioGroup, userId }, input) => {
    const taxYear = taxYearOf(input?.taxYear)
    const result = await reopenTaxYear(admin, fundId, portfolioGroup, userId, taxYear, String(input?.reason ?? ''))
    if ('error' in result) fail(result)
    return { vehicle: portfolioGroup, taxYear, reopened: true, issuedPackages: result.issuedPackages }
  },

  k_one_packages: async (ctx, input) => {
    requireCarryAccess(ctx)
    if (input?.packageId || input?.taxYear !== undefined) {
      const pkg = await resolvePackage(ctx, input)
      return { vehicle: ctx.portfolioGroup, ...(await loadK1PackageDetail(ctx.admin, ctx.fundId, pkg.id)) }
    }
    const vehicleId = await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    const packages = await listK1Packages(ctx.admin, ctx.fundId, v => v === vehicleId && canSeeVehicle(ctx.access, v))
    return { vehicle: ctx.portfolioGroup, packages }
  },

  generate_k_one_package: async (ctx, input) => {
    requireCarryAccess(ctx)
    const taxYear = taxYearOf(input?.taxYear)
    const result = await generateK1Package(ctx.admin, ctx.fundId, ctx.portfolioGroup, ctx.userId, taxYear)
    if ('error' in result) fail(result)
    await recordAudit(ctx.admin, {
      fundId: ctx.fundId, actorId: ctx.userId, action: 'k1.generate', subjectType: 'k1_package', subjectId: result.packageId,
      details: { group: ctx.portfolioGroup, taxYear, version: result.version, partners: result.partnerCount, blockers: result.blockers.length },
    })
    return { vehicle: ctx.portfolioGroup, ...result, taxYear }
  },

  finalize_k_one_package: async (ctx, input) => {
    requireCarryAccess(ctx)
    const pkg = await resolvePackage(ctx, input)
    const result = await finalizeK1Package(ctx.admin, ctx.fundId, pkg.id, ctx.userId)
    if ('error' in result) fail(result)
    await recordAudit(ctx.admin, { fundId: ctx.fundId, actorId: ctx.userId, action: 'k1.finalize', subjectType: 'k1_package', subjectId: pkg.id })
    return { vehicle: ctx.portfolioGroup, packageId: pkg.id, taxYear: pkg.tax_year, version: pkg.version, finalized: true }
  },

  amend_k_one_package: async (ctx, input) => {
    requireCarryAccess(ctx)
    const taxYear = taxYearOf(input?.taxYear)
    const result = await amendK1Package(ctx.admin, ctx.fundId, ctx.portfolioGroup, ctx.userId, taxYear)
    if ('error' in result) fail(result)
    await recordAudit(ctx.admin, {
      fundId: ctx.fundId, actorId: ctx.userId, action: 'k1.amend', subjectType: 'k1_package', subjectId: result.packageId,
      details: { group: ctx.portfolioGroup, taxYear, version: result.version, partners: result.partnerCount, blockers: result.blockers.length },
    })
    return { vehicle: ctx.portfolioGroup, ...result, taxYear }
  },

  k_one_delivery_plan: async (ctx, input) => {
    const pkg = await resolvePackage(ctx, input)
    return { vehicle: ctx.portfolioGroup, ...(await loadK1DeliveryPlan(ctx.admin, ctx.fundId, pkg)) }
  },

  record_k_one_consent: async (ctx, input) => {
    if (!ctx.userId) throw new Error('This needs a signed-in member; this credential has no user.')
    const lp = await resolveEntity(ctx, input?.lp)
    const action = input?.status === 'withdrawn' ? 'withdraw' : input?.status === 'granted' ? 'consent' : null
    if (!action) throw new Error('status is granted or withdrawn.')
    const row = unwrap(await writeK1Delivery(ctx.admin, ctx.fundId, ctx.userId, lp.entityId, {
      action,
      consentedAt: input?.consentedAt,
      disclosureText: input?.disclosureText,
      formatDescription: input?.formatDescription,
      evidenceNote: input?.evidenceNote,
      evidenceDocumentId: input?.evidenceDocumentId,
    }))
    return { lp: lp.entityName, status: input.status, consentId: row?.id ?? null }
  },

  deliver_k_one: async (ctx, input) => {
    const denied = adminOnlyDenial(ctx.access.role, 'deliver K-1s to LPs')
    if (denied) throw new Error(denied)
    if (!ctx.userId) throw new Error('This needs a signed-in member; this credential has no user.')
    const pkg = await resolvePackage(ctx, input)
    const lp = await resolveEntity(ctx, input?.lp)
    const row = unwrap(await writeK1Delivery(ctx.admin, ctx.fundId, ctx.userId, lp.entityId, {
      action: 'deliver', packageId: pkg.id, method: input?.method, notes: input?.notes,
    }))
    return { vehicle: ctx.portfolioGroup, lp: lp.entityName, packageId: pkg.id, taxYear: pkg.tax_year, method: row?.method ?? input?.method, deliveredAt: row?.delivered_at ?? null }
  },

  state_tax_worklist: async (ctx, input) => {
    requireCarryAccess(ctx)
    const pkg = await resolvePackage(ctx, input)
    return { vehicle: ctx.portfolioGroup, ...(await loadStateWorklist(ctx.admin, ctx.fundId, pkg)) }
  },

  tax_forms: async ({ admin, fundId, access }, input) => {
    const asOf = typeof input?.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.asOf) ? input.asOf : new Date().toISOString().slice(0, 10)
    const scope = await lpToolScope(admin, access)
    return loadTaxFormStanding(admin, fundId, scope.entityIds, asOf)
  },

  realized_gains: async ({ admin, fundId, portfolioGroup }, input) => {
    const year = Number(input?.year)
    const period = Number.isInteger(year) && input?.year !== undefined
      ? { start: `${year}-01-01`, end: `${year}-12-31` }
      : { start: input?.start ? String(input.start) : null, end: input?.end ? String(input.end) : null }
    return { vehicle: portfolioGroup, ...(await loadRealizedGains(admin, fundId, portfolioGroup, period)) }
  },
}
