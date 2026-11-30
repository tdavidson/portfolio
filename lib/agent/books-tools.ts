// Handlers for the BOOKS tools (books-tools-manifest.ts). Each calls the function its web route calls.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { listVendors, saveVendor, updateVendor } from '@/lib/accounting/vendors'
import { loadVendorPayments } from '@/lib/accounting/vendor-payments-load'
import { updateChartAccount } from '@/lib/accounting/chart-edit'
import { accountIdByCode } from '@/lib/accounting/persist'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { unwrap } from '@/lib/service-outcome'

async function resolveVendorId(ctx: AgentToolContext, ref: unknown): Promise<string> {
  const needle = String(ref ?? '').trim()
  if (!needle) throw new Error('Name the vendor.')
  const vendors = await listVendors(ctx.admin, ctx.fundId)
  const byId = vendors.find(v => v.id === needle)
  if (byId) return byId.id
  const lower = needle.toLowerCase()
  let hits = vendors.filter(v => v.name.toLowerCase() === lower)
  if (hits.length === 0) hits = vendors.filter(v => v.name.toLowerCase().includes(lower))
  if (hits.length === 1) return hits[0].id
  if (hits.length > 1) throw new Error(`"${needle}" matches ${hits.length} vendors (${hits.map(v => v.name).join(', ')}). Pass one.`)
  throw new Error(`No vendor matching "${needle}".`)
}

export const BOOKS_HANDLERS: Record<string, AgentToolHandler> = {
  vendors: async (ctx) => ({ vendors: await listVendors(ctx.admin, ctx.fundId) }),

  save_vendor: async (ctx, input) => unwrap(await saveVendor(ctx.admin, ctx.fundId, input ?? {})),

  update_vendor: async (ctx, input) => {
    const { vendor, ...rest } = input ?? {}
    return unwrap(await updateVendor(ctx.admin, ctx.fundId, { ...rest, id: await resolveVendorId(ctx, vendor) }))
  },

  vendor_payments: async (ctx, input) => {
    const year = Number(input?.year)
    if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new Error('A four-digit year is required.')
    return { vehicle: ctx.portfolioGroup, year, ...(await loadVendorPayments(ctx.admin, ctx.fundId, ctx.portfolioGroup, year)) }
  },

  update_account: async (ctx, input) => {
    const codes = await accountIdByCode(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    const id = codes.get(String(input?.accountCode ?? ''))
    if (!id) throw new Error(`Unknown account code ${input?.accountCode} for ${ctx.portfolioGroup}`)
    const vehicleId = await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    const body: Record<string, unknown> = { id }
    if (typeof input?.name === 'string') body.name = input.name
    if (typeof input?.isActive === 'boolean') body.isActive = input.isActive
    if (input && 'reportingCategory' in input) body.reportingCategory = input.reportingCategory
    return { vehicle: ctx.portfolioGroup, account: unwrap(await updateChartAccount(ctx.admin, ctx.fundId, vehicleId, body)) }
  },
}
