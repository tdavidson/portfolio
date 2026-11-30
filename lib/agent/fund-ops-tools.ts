// Handlers for the FUND OPERATIONS tools (fund-ops-tools-manifest.ts). Each calls the function its
// web route calls, on the vehicle the call is served for.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { vehicleKindByName } from '@/lib/accounting/vehicle-domain'
import { isManagementCompany } from '@/lib/vehicle-kinds'
import { loadIntercompanyRegister, loadMancoDashboard, recordIntercompanyCharge, settleMancoCharge } from '@/lib/accounting/manco-dashboard'
import { loadDealCarry } from '@/lib/accounting/deal-carry-load'
import { createClosing, deleteClosing, listClosings, updateClosing } from '@/lib/accounting/closings'
import { unwrap } from '@/lib/service-outcome'
import { resolveEntity } from './lp-record-tools'

function userOf(ctx: AgentToolContext): string {
  if (!ctx.userId) throw new Error('This needs a signed-in member; this credential has no user.')
  return ctx.userId
}

/** As the manco routes' resolveMancoGroupOr400: the vehicle must be a management company. */
async function requireManco(ctx: AgentToolContext) {
  if (!isManagementCompany(await vehicleKindByName(ctx.admin, ctx.fundId, ctx.portfolioGroup))) {
    throw new Error(`${ctx.portfolioGroup} is not a management company. Name the management company as vehicle.`)
  }
}

async function vehicleId(ctx: AgentToolContext): Promise<string> {
  const id = await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup)
  if (!id) throw new Error(`Unknown vehicle "${ctx.portfolioGroup}".`)
  return id
}

async function resolveClosing(ctx: AgentToolContext, ref: unknown) {
  const { closings } = unwrap(await listClosings(ctx.admin, ctx.fundId, ctx.portfolioGroup, await vehicleId(ctx)))
  const needle = String(ref ?? '').trim()
  const hit = closings.find(c => c.id === needle) ?? closings.filter(c => c.name.toLowerCase() === needle.toLowerCase())[0]
  if (!hit) throw new Error(`No closing "${needle}" on ${ctx.portfolioGroup}. lp_closings lists them.`)
  return hit
}

export const FUND_OPS_HANDLERS: Record<string, AgentToolHandler> = {
  manco_overview: async (ctx, input) => {
    await requireManco(ctx)
    return { ...(await loadMancoDashboard(ctx.admin, ctx.fundId, ctx.portfolioGroup, input?.start, input?.end)), vehicle: ctx.portfolioGroup }
  },

  intercompany_charges: async (ctx) => {
    await requireManco(ctx)
    return { vehicle: ctx.portfolioGroup, ...unwrap(await loadIntercompanyRegister(ctx.admin, ctx.fundId, ctx.portfolioGroup)) }
  },

  record_intercompany_charge: async (ctx, input) => {
    await requireManco(ctx)
    const { counterparties } = unwrap(await loadIntercompanyRegister(ctx.admin, ctx.fundId, ctx.portfolioGroup))
    const ref = String(input?.counterparty ?? '').trim()
    const other = (counterparties as { id: string; name: string }[]).find(v => v.id === ref || v.name.toLowerCase() === ref.toLowerCase())
    if (!other) throw new Error(`"${ref}" is not a fund or SPV this management company can bill. intercompany_charges lists them.`)
    const result = unwrap(await recordIntercompanyCharge(ctx.admin, ctx.fundId, userOf(ctx), ctx.portfolioGroup, {
      kind: input?.kind, chargeDate: input?.chargeDate, amount: input?.amount, direction: input?.direction, memo: input?.memo,
      counterpartyVehicleId: other.id,
    }))
    return { vehicle: ctx.portfolioGroup, counterparty: other.name, chargeId: result.id }
  },

  settle_intercompany_charge: async (ctx, input) => {
    await requireManco(ctx)
    unwrap(await settleMancoCharge(ctx.admin, ctx.fundId, userOf(ctx), ctx.portfolioGroup, { id: input?.chargeId, settledDate: input?.settledDate }))
    return { vehicle: ctx.portfolioGroup, chargeId: input?.chargeId, settled: true }
  },

  deal_carry: async (ctx) => loadDealCarry(ctx.admin, ctx.fundId, ctx.portfolioGroup),

  lp_closings: async (ctx) => ({
    vehicle: ctx.portfolioGroup,
    ...unwrap(await listClosings(ctx.admin, ctx.fundId, ctx.portfolioGroup, await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup))),
  }),

  add_lp_closing: async (ctx, input) => {
    const result = unwrap(await createClosing(ctx.admin, ctx.fundId, await vehicleId(ctx), { name: input?.name, closeDate: input?.closeDate, notes: input?.notes }))
    return { vehicle: ctx.portfolioGroup, closingId: result.id }
  },

  update_lp_closing: async (ctx, input) => {
    const closing = await resolveClosing(ctx, input?.closing)
    const body: Record<string, unknown> = { id: closing.id }
    for (const k of ['name', 'closeDate', 'notes'] as const) if (input && k in input) body[k] = input[k]
    if (Array.isArray(input?.members)) {
      const ids: string[] = []
      for (const ref of input.members) ids.push((await resolveEntity(ctx, ref)).entityId)
      body.members = ids
    }
    unwrap(await updateClosing(ctx.admin, ctx.fundId, await vehicleId(ctx), body))
    return { vehicle: ctx.portfolioGroup, closingId: closing.id, ...unwrap(await listClosings(ctx.admin, ctx.fundId, ctx.portfolioGroup, await vehicleId(ctx))) }
  },

  delete_lp_closing: async (ctx, input) => {
    const closing = await resolveClosing(ctx, input?.closing)
    unwrap(await deleteClosing(ctx.admin, ctx.fundId, await vehicleId(ctx), closing.id))
    return { vehicle: ctx.portfolioGroup, closingId: closing.id, deleted: true }
  },
}
