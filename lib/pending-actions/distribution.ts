import type { ActionDeps, PreviewResult } from './types'
import { resolveVehicle } from '@/lib/accounting/agent-tools'
import { declareDistribution } from '@/lib/accounting/distributions'
import { previewWithChecks, ISO_DATE } from '@/lib/accounting/distribution-review'
import { voidDistribution, voidDistributionPlan } from '@/lib/accounting/distribution-void'
import { mayTouchInvestments } from '@/lib/accounting/investment-access'
import { loadEntityNames } from '@/lib/accounting/load'
import { postDistributionDeductions } from '@/lib/accounting/call-extras'
import { recordRegisterPayments } from '@/lib/accounting/register-import'
import { describeCharges, describePayments, linesMap, partnerResolver, resolveCharges, resolvePayments, type ChargeRef, type PaymentRef } from './register-extras'

export interface DeclareDistributionActionInput {
  vehicle?: string
  distributionDate: string
  /** Fund-wide amount to distribute, split through the vehicle's waterfall (or pro-rata). */
  total: number
  description?: string | null
  /** 'pro_rata' forces the capital-balance split even when the vehicle has carry terms. */
  method?: 'waterfall' | 'pro_rata' | null
  /**
   * Hand-typed per-LP amounts, as the Capital accounts page's manual split takes them: no waterfall,
   * no carry lines. They must add up to total.
   */
  lines?: { lp: string; amount: number }[] | null
  /** Fees, tax withheld or an unpaid call netted off — taken from what each partner is owed. */
  deductions?: ChargeRef[] | null
  /** What has already been paid out to each partner (an imported register). */
  payments?: PaymentRef[] | null
  /** The K-1 character, as the Capital accounts page takes it; default the waterfall's suggestion. */
  character?: { returnOfCapital: number; realizedGain: number; income: number } | null
}

/** The character asked for, checked against the total; undefined when none was given. */
export function characterOf(input: Pick<DeclareDistributionActionInput, 'character'>, total: number) {
  const c = input.character
  if (!c) return undefined
  const out = { returnOfCapital: Number(c.returnOfCapital ?? 0), realizedGain: Number(c.realizedGain ?? 0), income: Number(c.income ?? 0) }
  if (Object.values(out).some(v => !Number.isFinite(v) || v < 0)) throw new Error('character parts must be amounts of zero or more.')
  const sum = Math.round((out.returnOfCapital + out.realizedGain + out.income) * 100) / 100
  if (Math.abs(sum - total) >= 0.005) throw new Error(`The character adds up to ${sum}, not the total ${total}.`)
  return out
}

async function extrasOf(deps: ActionDeps, group: string, input: DeclareDistributionActionInput) {
  const partners = await partnerResolver(deps.admin, deps.fundId, group)
  return {
    partners,
    deductions: await resolveCharges(deps.admin, deps.fundId, group, partners, input.deductions, 'deduction'),
    payments: resolvePayments(partners, input.payments),
  }
}

/** After the declare, as the Capital accounts page does: deductions, then imported payments. */
async function postExtras(deps: ActionDeps, group: string, distributionId: string, date: string, lines: { lpEntityId: string; amount: number }[], x: Awaited<ReturnType<typeof extrasOf>>) {
  const extras: Record<string, unknown> = {}
  const byLp = linesMap(lines)
  if (x.deductions.length > 0) {
    const d = await postDistributionDeductions(deps.admin, deps.fundId, group, deps.userId, { distributionId, date, lines: byLp, deductions: x.deductions })
    Object.assign(extras, 'error' in d ? { deductionsError: d.error } : { deductionsPosted: d.posted })
  }
  if (x.payments.length > 0) {
    const paid = await recordRegisterPayments(deps.admin, deps.fundId, group, deps.userId, {
      kind: 'distribution', registerId: distributionId, registerDate: date, lines: byLp, payments: x.payments,
    })
    Object.assign(extras, 'error' in paid ? { paymentsError: paid.error } : { paymentsPosted: paid.posted })
  }
  return extras
}

/** The caller's hand-typed lines resolved to this vehicle's partners, or null for a computed split. */
async function manualLines(deps: ActionDeps, group: string, input: DeclareDistributionActionInput, total: number) {
  if (!Array.isArray(input.lines) || input.lines.length === 0) return null
  const names = await loadEntityNames(deps.admin, deps.fundId, group)
  const entries = Array.from(names.entries())
  const out = new Map<string, number>()
  for (const l of input.lines) {
    const ref = String(l?.lp ?? '').trim()
    const amount = Number(l?.amount)
    if (!ref) throw new Error('Each line names an LP.')
    if (!Number.isFinite(amount) || amount <= 0) throw new Error(`The line for ${ref} needs an amount above zero.`)
    const lower = ref.toLowerCase()
    let hits = entries.filter(([id, name]) => id === ref || name.toLowerCase() === lower)
    if (hits.length === 0) hits = entries.filter(([, name]) => name.toLowerCase().includes(lower))
    if (hits.length === 0) throw new Error(`No partner of ${group} matching "${ref}".`)
    if (hits.length > 1) throw new Error(`"${ref}" matches ${hits.length} partners of ${group} (${hits.map(h => h[1]).join(', ')}). Pass one.`)
    out.set(hits[0][0], Math.round(((out.get(hits[0][0]) ?? 0) + amount) * 100) / 100)
  }
  const lines = Array.from(out, ([lpEntityId, amount]) => ({ lpEntityId, amount }))
  const sum = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100
  if (Math.abs(sum - total) >= 0.005) throw new Error(`The lines add up to ${sum}, not the total ${total}.`)
  return { lines, names }
}

function validate(input: DeclareDistributionActionInput) {
  if (!ISO_DATE.test(String(input?.distributionDate ?? ''))) throw new Error('distributionDate must be YYYY-MM-DD.')
  const total = Number(input?.total)
  if (!Number.isFinite(total) || total <= 0) throw new Error('total must be a positive amount.')
  return { total: Math.round(total * 100) / 100, method: input?.method === 'pro_rata' ? 'pro_rata' as const : 'waterfall' as const }
}

/**
 * The split the distribution would get, writing nothing: each partner's line (the GP's own capital
 * and its carry apart), the tiers, and the checks. The approver reads this; nothing is posted.
 */
export async function previewDeclareDistribution(deps: ActionDeps, input: DeclareDistributionActionInput): Promise<PreviewResult> {
  const { total, method } = validate(input)
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const manual = await manualLines(deps, group, input, total)
  const character = characterOf(input, total)
  const x = await extrasOf(deps, group, input)
  const extraDetails = { deductions: describeCharges(x.deductions, x.partners), payments: describePayments(x.payments, x.partners), ...(character ? { character } : {}) }
  if (manual) {
    return {
      summary: `Declare a ${total} distribution in ${group} on ${input.distributionDate}, with hand-typed per-LP amounts`,
      details: {
        vehicle: group,
        distributionDate: input.distributionDate,
        description: input.description ?? null,
        total,
        method: 'manual',
        perPartner: manual.lines.map(l => ({ partner: manual.names.get(l.lpEntityId) ?? l.lpEntityId, line: 'distribution', amount: l.amount })),
        note: 'Hand-typed lines: no waterfall, no carried interest lines.',
        ...extraDetails,
      },
    }
  }
  const p = await previewWithChecks(deps.admin, deps.fundId, group, total, input.distributionDate, method)
  const breakdown = new Map(p.lineBreakdown.map(b => [b.lpEntityId, b]))
  const name = (id: string) => p.names[id] ?? id
  return {
    summary: `Declare a ${total} distribution in ${group} on ${input.distributionDate}, ${p.method === 'waterfall' ? 'through the waterfall' : 'pro-rata by capital'}`,
    details: {
      vehicle: group,
      distributionDate: input.distributionDate,
      description: input.description ?? null,
      total,
      method: p.method,
      terms: p.terms,
      tiers: p.method === 'waterfall' ? p.tiers : null,
      perPartner: [
        ...p.lines.map(l => ({ partner: name(l.lpEntityId), line: 'distribution on capital', amount: l.amount, ...(breakdown.get(l.lpEntityId) ?? {}) })),
        ...p.carryLines.map(l => ({ partner: name(l.lpEntityId), line: 'carried interest', amount: l.amount })),
      ].map(r => { const { lpEntityId: _id, ...rest } = r as Record<string, unknown>; return rest }),
      suggestedCharacter: p.suggestedCharacter,
      missing: p.checks.missing,
      flags: p.checks.flags,
      ...extraDetails,
    },
  }
}

/**
 * Declare it: split again from the LIVE books (a stale preview cannot post outdated amounts),
 * refuse what the checks call a blocker, and declare through the same path the Capital accounts
 * page uses, with the waterfall's tiers, per-line breakdown and suggested character.
 */
export async function executeDeclareDistribution(deps: ActionDeps, input: DeclareDistributionActionInput): Promise<{ distributionId: string } & Record<string, unknown>> {
  const { total, method } = validate(input)
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const manual = await manualLines(deps, group, input, total)
  const character = characterOf(input, total)
  const x = await extrasOf(deps, group, input)
  if (manual) {
    const result = await declareDistribution(deps.admin, deps.fundId, group, deps.userId, {
      requestKey: `agent:${deps.userId}:${group}:${input.distributionDate}:${total}:manual`.slice(0, 100),
      distributionDate: input.distributionDate,
      description: input.description ?? null,
      scope: 'per_lp',
      lines: manual.lines,
      splitMethod: 'manual',
      character,
    })
    if ('error' in result) throw new Error(result.error)
    return { distributionId: result.distributionId, ...(await postExtras(deps, group, result.distributionId, input.distributionDate, manual.lines, x)) }
  }
  const p = await previewWithChecks(deps.admin, deps.fundId, group, total, input.distributionDate, method)
  const blockers = p.checks.flags.filter(f => f.severity === 'blocker')
  if (blockers.length > 0) throw new Error(blockers.map(f => f.message).join(' '))
  const required = p.checks.missing.filter(m => m.required)
  if (required.length > 0) throw new Error(`Missing: ${required.map(m => m.label).join(', ')}.`)
  const waterfall = p.method === 'waterfall'
  const result = await declareDistribution(deps.admin, deps.fundId, group, deps.userId, {
    requestKey: `agent:${deps.userId}:${group}:${input.distributionDate}:${total}:${p.method}`.slice(0, 100),
    distributionDate: input.distributionDate,
    description: input.description ?? null,
    scope: 'fund_wide',
    lines: p.lines,
    carryLines: p.carryLines,
    splitMethod: p.method,
    tiers: waterfall ? p.tiers : null,
    lineBreakdown: waterfall ? p.lineBreakdown : null,
    character: character ?? (waterfall ? p.suggestedCharacter : undefined),
  })
  if ('error' in result) throw new Error(result.error)
  return { distributionId: result.distributionId, ...(await postExtras(deps, group, result.distributionId, input.distributionDate, p.lines, x)) }
}

export interface VoidDistributionActionInput {
  vehicle?: string
  distributionId: string
  reason: string
  reverseDate?: string | null
}

function validateVoid(input: VoidDistributionActionInput) {
  const distributionId = String(input?.distributionId ?? '').trim()
  if (!distributionId) throw new Error('distributionId is required (list_distributions).')
  const reason = String(input?.reason ?? '').trim()
  if (!reason) throw new Error('A reason is required to void a distribution.')
  const reverseDate = input?.reverseDate ? String(input.reverseDate) : null
  if (reverseDate && !ISO_DATE.test(reverseDate)) throw new Error('reverseDate must be YYYY-MM-DD.')
  return { distributionId, reason, reverseDate }
}

/** What voiding would take off the books, and whether it would be refused (a payment against it). */
export async function previewVoidDistribution(deps: ActionDeps, input: VoidDistributionActionInput): Promise<PreviewResult> {
  const { distributionId, reason, reverseDate } = validateVoid(input)
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const plan = await voidDistributionPlan(deps.admin, deps.fundId, group, distributionId)
  if ('error' in plan) throw new Error(plan.error)
  return {
    summary: `${reverseDate ? `Reverse on ${reverseDate}` : 'Void'} the ${plan.total} distribution declared ${plan.date} in ${group}`,
    details: {
      vehicle: group,
      distributionId,
      date: plan.date,
      description: plan.description,
      total: plan.total,
      reason,
      mode: reverseDate ? 'reverse' : 'void',
      reverseDate,
      perPartner: plan.partners.map(p => ({ partner: p.name, amount: p.amount, paid: p.settled })),
      noticesIssued: plan.noticesIssued,
      ...(plan.noticesIssued > 0 ? { noticeWarning: `${plan.noticesIssued} partner notice(s) were issued for it; tell those partners it was withdrawn.` } : {}),
      refused: plan.problem,
    },
  }
}

export async function executeVoidDistribution(deps: ActionDeps, input: VoidDistributionActionInput): Promise<{ distributionId: string; mode: 'void' | 'reverse' }> {
  const { distributionId, reason, reverseDate } = validateVoid(input)
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const out = await voidDistribution(deps.admin, {
    fundId: deps.fundId, userId: deps.userId, role: deps.access.role,
    mayTouchInvestments: async () => mayTouchInvestments(deps.access),
  }, group, { distributionId, reason, reverseDate })
  if ('error' in out) throw new Error(out.error)
  return { distributionId: out.distributionId, mode: out.mode }
}
