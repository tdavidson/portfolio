// Handlers for the GP ECONOMICS tools (gp-economics-tools-manifest.ts). Each calls the function its
// web route calls, on the vehicle the call is served for.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import {
  deleteCarryPayment, gpLinkFor, loadGpEconomics, reconcileCarryPayment, recordCarryPayment, setCarryWeight, setOwnershipWeight,
} from '@/lib/accounting/gp-economics'
import { addEscrowEvent, deleteEscrowEvent, escrowBalance, loadEscrowEvents } from '@/lib/accounting/carry-escrow'
import { addPortfolioFee, deletePortfolioFee, loadPortfolioFees } from '@/lib/accounting/portfolio-fees'
import { resolveCompany } from './portfolio-tools'

async function gpLink(ctx: AgentToolContext) {
  const link = await gpLinkFor(ctx.admin, ctx.fundId, ctx.portfolioGroup)
  if (!link) throw new Error(`${ctx.portfolioGroup} is not a GP/associate entity.`)
  return link
}

/** A member of this GP entity, by lp entity id or name. */
async function resolveMember(ctx: AgentToolContext, ref: unknown) {
  const gp = await loadGpEconomics(ctx.admin, ctx.fundId, ctx.portfolioGroup)
  if (!gp) throw new Error(`${ctx.portfolioGroup} is not a GP/associate entity.`)
  const needle = String(ref ?? '').trim()
  if (!needle) throw new Error('Name the member.')
  const byId = gp.partners.find(p => p.lpEntityId === needle)
  if (byId) return byId
  const lower = needle.toLowerCase()
  let hits = gp.partners.filter(p => p.name.toLowerCase() === lower)
  if (hits.length === 0) hits = gp.partners.filter(p => p.name.toLowerCase().includes(lower))
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) throw new Error(`"${needle}" matches ${hits.length} members (${hits.map(h => h.name).join(', ')}). Pass one.`)
  throw new Error(`No member of ${ctx.portfolioGroup} matching "${needle}".`)
}

function weight(v: unknown): number | null {
  if (v === null || v === '' || v === undefined) return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) throw new Error('Weights must be zero or positive.')
  return n
}

function userOf(ctx: AgentToolContext): string {
  if (!ctx.userId) throw new Error('This needs a signed-in member; this credential has no user.')
  return ctx.userId
}

function failed(result: { error: string }): never {
  throw new Error(result.error)
}

export const GP_ECONOMICS_HANDLERS: Record<string, AgentToolHandler> = {
  gp_economics: async (ctx, input) => {
    const asOf = typeof input?.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.asOf) ? input.asOf : undefined
    return { vehicle: ctx.portfolioGroup, gp: await loadGpEconomics(ctx.admin, ctx.fundId, ctx.portfolioGroup, asOf) }
  },

  set_gp_member_weights: async (ctx, input) => {
    const link = await gpLink(ctx)
    const member = await resolveMember(ctx, input?.member)
    if (input && 'ownershipWeight' in input) await setOwnershipWeight(ctx.admin, ctx.fundId, link.vehicleId, member.lpEntityId, weight(input.ownershipWeight))
    if (input && 'carryWeight' in input) await setCarryWeight(ctx.admin, ctx.fundId, link.vehicleId, member.lpEntityId, weight(input.carryWeight))
    return { vehicle: ctx.portfolioGroup, member: member.name, gp: await loadGpEconomics(ctx.admin, ctx.fundId, ctx.portfolioGroup) }
  },

  record_carry_payment: async (ctx, input) => {
    const link = await gpLink(ctx)
    const member = await resolveMember(ctx, input?.member)
    const paidDate = String(input?.paidDate ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) throw new Error('paidDate must be YYYY-MM-DD.')
    const { id } = await recordCarryPayment(ctx.admin, ctx.fundId, ctx.userId ?? null, {
      vehicleId: link.vehicleId,
      lpEntityId: member.lpEntityId,
      paidDate,
      amount: Number(input?.amount),
      memo: typeof input?.memo === 'string' ? input.memo : undefined,
      journalEntryId: typeof input?.journalEntryId === 'string' ? input.journalEntryId : undefined,
    })
    return { vehicle: ctx.portfolioGroup, member: member.name, paymentId: id }
  },

  link_carry_payment: async (ctx, input) => {
    const link = await gpLink(ctx)
    const id = String(input?.paymentId ?? '')
    await reconcileCarryPayment(ctx.admin, ctx.fundId, link.vehicleId, id, typeof input?.journalEntryId === 'string' ? input.journalEntryId : undefined, input?.separate === true)
    return { vehicle: ctx.portfolioGroup, paymentId: id, linked: true }
  },

  delete_carry_payment: async (ctx, input) => {
    await gpLink(ctx)
    const id = String(input?.paymentId ?? '')
    // Only a payment of this vehicle, as gp_economics lists them.
    const gp = await loadGpEconomics(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    if (!gp?.payments.some(p => p.id === id)) throw new Error(`No carry payment ${id} on ${ctx.portfolioGroup}.`)
    await deleteCarryPayment(ctx.admin, ctx.fundId, id)
    return { vehicle: ctx.portfolioGroup, paymentId: id, deleted: true }
  },

  carry_escrow: async (ctx) => {
    const events = await loadEscrowEvents(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    if ('error' in events) failed(events)
    return { vehicle: ctx.portfolioGroup, events, balance: escrowBalance(events) }
  },

  record_carry_escrow: async (ctx, input) => {
    const saved = await addEscrowEvent(ctx.admin, ctx.fundId, ctx.portfolioGroup, input ?? {}, userOf(ctx))
    if ('error' in saved) failed(saved)
    return { vehicle: ctx.portfolioGroup, event: saved.event }
  },

  delete_carry_escrow: async (ctx, input) => {
    const removed = await deleteEscrowEvent(ctx.admin, ctx.fundId, ctx.portfolioGroup, String(input?.id ?? ''))
    if ('error' in removed) failed(removed)
    return { vehicle: ctx.portfolioGroup, id: input?.id, deleted: true }
  },

  portfolio_fees: async (ctx) => {
    const fees = await loadPortfolioFees(ctx.admin, ctx.fundId, ctx.portfolioGroup)
    if ('error' in fees) failed(fees)
    return { vehicle: ctx.portfolioGroup, fees }
  },

  record_portfolio_fee: async (ctx, input) => {
    const body: Record<string, unknown> = { ...(input ?? {}) }
    delete body.company
    delete body.vehicle
    if (input?.company) body.companyId = (await resolveCompany(ctx.admin, ctx.fundId, String(input.company), ctx.access)).id
    const saved = await addPortfolioFee(ctx.admin, ctx.fundId, ctx.portfolioGroup, body, userOf(ctx))
    if ('error' in saved) failed(saved)
    return { vehicle: ctx.portfolioGroup, fee: saved.fee }
  },

  delete_portfolio_fee: async (ctx, input) => {
    const removed = await deletePortfolioFee(ctx.admin, ctx.fundId, ctx.portfolioGroup, String(input?.id ?? ''))
    if ('error' in removed) failed(removed)
    return { vehicle: ctx.portfolioGroup, id: input?.id, deleted: true }
  },
}
