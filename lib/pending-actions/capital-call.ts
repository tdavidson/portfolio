import type { ActionDeps, PreviewResult } from './types'
import { proRataCall, issueCapitalCall } from '@/lib/accounting/capital-calls'
import { loadOwnership, loadEntityNames } from '@/lib/accounting/load'
import { resolveVehicle } from '@/lib/accounting/agent-tools'
import { checkCapitalCall, normalizePurposes, type CallPurpose, type NoticePeriodBasis, type StatedPartner } from '@/lib/accounting/capital-call-check'
import { loadCallFacts } from '@/lib/accounting/proposed-calls'
import { advanceBalances, applyAdvancesToCall, postCallCharges } from '@/lib/accounting/call-extras'
import { recordRegisterPayments } from '@/lib/accounting/register-import'
import { describeCharges, describePayments, linesMap, partnerResolver, resolveCharges, resolvePayments, type ChargeRef, type PaymentRef } from './register-extras'

export interface IssueCapitalCallInput {
  vehicle?: string
  callDate: string
  description?: string | null
  /** Fund-wide amount to split across LPs pro-rata by commitment. */
  total: number
  dueDate?: string | null
  /** What the call is for, with amounts. Frozen on the call and shown on each LP's notice. */
  purposes?: CallPurpose[] | null
  /** The LPA notice period as the user stated it. The vehicle's recorded term is checked too. */
  noticePeriodDays?: number | null
  noticePeriodBasis?: NoticePeriodBasis | null
  /** LP figures the user stated; compared with the register, never used for the split. */
  statedPartners?: StatedPartner[] | null
  /**
   * Per-LP amounts instead of the pro-rata split, as the Capital Calls page's per-LP call takes
   * them (scope per_lp). They must add up to total.
   */
  lines?: { lp: string; amount: number }[] | null
  /** Other amounts partners owe, collected with the call (to an income or expense account by code). */
  charges?: ChargeRef[] | null
  /** What partners have already paid against their lines (an imported register). */
  payments?: PaymentRef[] | null
}

const roundCents = (n: number) => Math.round(n * 100) / 100

/** The caller's per-LP lines resolved to this vehicle's partners, or null for a pro-rata call. */
async function explicitLines(deps: ActionDeps, group: string, input: IssueCapitalCallInput): Promise<{ lpEntityId: string; amount: number }[] | null> {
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
    out.set(hits[0][0], roundCents((out.get(hits[0][0]) ?? 0) + amount))
  }
  const lines = Array.from(out, ([lpEntityId, amount]) => ({ lpEntityId, amount }))
  const sum = roundCents(lines.reduce((s, l) => s + l.amount, 0))
  if (Math.abs(sum - roundCents(Number(input.total))) >= 0.005) throw new Error(`The lines add up to ${sum}, not the total ${input.total}.`)
  return lines
}

/**
 * The checks judge a pro-rata split. For per-LP lines, the uncalled-commitment check is redone
 * against the amounts actually asked of each partner.
 */
function withLineChecks(checked: Awaited<ReturnType<typeof checkCapitalCall>>, lines: { lpEntityId: string; amount: number }[] | null) {
  if (!lines) return checked
  const byLp = new Map(checked.lines.map(l => [l.lpEntityId, l]))
  const flags = checked.flags.filter(f => f.code !== 'exceeds_uncalled_commitment')
  for (const l of lines) {
    const facts = byLp.get(l.lpEntityId)
    if (!facts) {
      flags.push({ code: 'no_commitment', severity: 'warning', subject: l.lpEntityId, message: `A line goes to a partner with no recorded commitment (${l.lpEntityId}).` } as any)
      continue
    }
    if (facts.calledToDate != null && roundCents(facts.commitment - facts.calledToDate - l.amount) < -0.005) {
      flags.push({
        code: 'exceeds_uncalled_commitment', severity: 'blocker', subject: l.lpEntityId,
        message: `${facts.name}'s line (${l.amount.toFixed(2)}) is more than their uncalled commitment (${roundCents(facts.commitment - facts.calledToDate).toFixed(2)}).`,
      } as any)
    }
  }
  return { ...checked, flags }
}

/**
 * The same checks a proposed call gets (lib/accounting/capital-call-check.ts), with the call date
 * as the notice date. The approver reads them in the preview; a blocker refuses the execute.
 */
async function checkInput(deps: ActionDeps, group: string, input: IssueCapitalCallInput) {
  const facts = await loadCallFacts(deps.admin, deps.fundId, group)
  return checkCapitalCall({
    total: input.total,
    purposes: input.purposes ?? [],
    noticeDate: input.callDate,
    dueDate: input.dueDate ?? null,
    noticePeriodDays: input.noticePeriodDays ?? null,
    noticePeriodBasis: input.noticePeriodBasis ?? null,
    description: input.description ?? null,
    statedPartners: input.statedPartners ?? null,
  }, facts)
}

/**
 * Read-only preview of a fund-wide capital call: resolve the vehicle, compute the per-LP pro-rata
 * split by commitment, and surface each LP's commitment + amount and the rounded total — WITHOUT
 * posting anything. `proRataCall` and the ownership/name loads are all reads.
 */
export async function previewIssueCapitalCall(deps: ActionDeps, input: IssueCapitalCallInput): Promise<PreviewResult> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })

  const explicit = await explicitLines(deps, group, input)
  const [lines, owners, names, rawChecked] = await Promise.all([
    explicit ?? proRataCall(deps.admin, deps.fundId, group, input.total),
    loadOwnership(deps.admin, deps.fundId, group),
    loadEntityNames(deps.admin, deps.fundId, group),
    checkInput(deps, group, input),
  ])
  const checked = withLineChecks(rawChecked, explicit)
  const partners = await partnerResolver(deps.admin, deps.fundId, group)
  const charges = await resolveCharges(deps.admin, deps.fundId, group, partners, input.charges, 'charge')
  const payments = resolvePayments(partners, input.payments)
  // Money partners sent ahead of the call meets their lines first, as the Capital calls page does.
  const advances = await advanceBalances(deps.admin, deps.fundId, group)
  const advancesApplied = lines
    .map(l => ({ partner: partners.nameOf(l.lpEntityId), amount: Math.round(Math.min(l.amount, advances.get(l.lpEntityId) ?? 0) * 100) / 100 }))
    .filter(a => a.amount > 0.005)
  const commitmentByLp = new Map(owners.map(o => [o.lpEntityId, o.commitment]))
  const perLp = lines.map(l => ({
    lp: names.get(l.lpEntityId) ?? l.lpEntityId,
    commitment: commitmentByLp.get(l.lpEntityId) ?? 0,
    amount: l.amount,
  }))
  const total = lines.reduce((s, l) => s + l.amount, 0)

  return {
    summary: `Issue a ${input.total} capital call across ${lines.length} LP${lines.length === 1 ? '' : 's'} on ${input.callDate}${explicit ? ' (per-LP amounts)' : ''}`,
    details: {
      vehicle: group, callDate: input.callDate, scope: explicit ? 'per_lp' : 'fund_wide', dueDate: input.dueDate ?? null, total, perLp,
      purposes: checked.purposes, earliestDueDate: checked.earliestDueDate,
      missing: checked.missing, flags: checked.flags,
      charges: describeCharges(charges, partners), advancesApplied, payments: describePayments(payments, partners),
    },
  }
}

/**
 * Execute the call: recompute the pro-rata split from LIVE commitments (so a stale preview can't
 * post outdated amounts) and issue it through the same `issueCapitalCall` path the accounting UI
 * uses. Posts the receivable/capital entry and records the call + lines. Refuses what the checks
 * call a blocker (purposes that don't add up, a due date before the call, more than an LP has
 * left uncalled); warnings were the approver's to read in the preview.
 */
export async function executeIssueCapitalCall(deps: ActionDeps, input: IssueCapitalCallInput): Promise<{ callId: string } & Record<string, unknown>> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const explicit = await explicitLines(deps, group, input)
  const checked = withLineChecks(await checkInput(deps, group, input), explicit)
  const partners = await partnerResolver(deps.admin, deps.fundId, group)
  const charges = await resolveCharges(deps.admin, deps.fundId, group, partners, input.charges, 'charge')
  const payments = resolvePayments(partners, input.payments)
  const blockers = checked.flags.filter(f => f.severity === 'blocker')
  if (blockers.length > 0) throw new Error(blockers.map(f => f.message).join(' '))
  // Per-LP lines are the caller's; a pro-rata split is recomputed from live commitments.
  const lines = explicit ?? await proRataCall(deps.admin, deps.fundId, group, input.total)
  const result = await issueCapitalCall(deps.admin, deps.fundId, group, deps.userId, {
    callDate: input.callDate,
    dueDate: input.dueDate ?? null,
    description: input.description ?? null,
    scope: explicit ? 'per_lp' : 'fund_wide',
    lines,
  })
  if ('error' in result) throw new Error(result.error)
  const purposes = normalizePurposes(input.purposes ?? [])
  if (purposes.length > 0) {
    await (deps.admin as any).from('capital_calls').update({ purposes }).eq('id', result.callId).eq('fund_id', deps.fundId)
  }
  // As the Capital calls page's issue: the call stands either way; anything that cannot be posted
  // after it is reported, and each step is idempotent, so retrying finishes what is left.
  const extras: Record<string, unknown> = {}
  const byLp = linesMap(lines)
  if (charges.length > 0) {
    const c = await postCallCharges(deps.admin, deps.fundId, group, deps.userId, { callId: result.callId, callDate: input.callDate, charges })
    Object.assign(extras, 'error' in c ? { chargesError: c.error } : { chargesPosted: c.posted })
  }
  const adv = await applyAdvancesToCall(deps.admin, deps.fundId, group, deps.userId, { callId: result.callId, callDate: input.callDate, lines: byLp })
  if ('error' in adv) extras.advancesError = adv.error
  else if (adv.applied.size) extras.advancesApplied = Object.fromEntries(adv.applied)
  if (payments.length > 0) {
    const paid = await recordRegisterPayments(deps.admin, deps.fundId, group, deps.userId, {
      kind: 'call', registerId: result.callId, registerDate: input.callDate, lines: byLp, payments,
    })
    Object.assign(extras, 'error' in paid ? { paymentsError: paid.error } : { paymentsPosted: paid.posted })
  }
  return { callId: result.callId, ...extras }
}
