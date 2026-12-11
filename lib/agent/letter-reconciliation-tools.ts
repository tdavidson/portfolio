// Handlers for the LETTER RECONCILIATION tools (letter-reconciliation-tools-manifest.ts).

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { unwrap } from '@/lib/service-outcome'
import { checkQuarterEnd, explainBreak, latestReconciliation, runReconciliation } from '@/lib/letter-reconciliation/run'
import { figureSetChanges, getFigureSet, latestFigureSet } from '@/lib/letter-reconciliation/figure-set'
import { figureChanges } from '@/lib/letter-reconciliation/watermark'
import { loadLetterCheckSettings, saveLetterCheckSettings } from '@/lib/letter-reconciliation/settings'
import type { StoredReconciliation } from '@/lib/letter-reconciliation/types'

async function vehicleOf(ctx: AgentToolContext): Promise<{ id: string; name: string }> {
  const id = await vehicleIdByName(ctx.admin, ctx.fundId, ctx.portfolioGroup)
  if (!id) throw new Error(`No vehicle named "${ctx.portfolioGroup}".`)
  return { id, name: ctx.portfolioGroup }
}

function quarterEndOf(input: Record<string, unknown>): string {
  const bad = checkQuarterEnd(input?.quarter_end)
  if (bad) throw new Error(bad)
  return String(input.quarter_end)
}

/** A run as the assistant reads it: open breaks first. */
export function presentRun(r: StoredReconciliation) {
  const order = { open: 0, explained: 1, tied: 2, not_applicable: 3 } as const
  return {
    vehicle: r.vehicle.name,
    reconciliationId: r.id,
    quarterEnd: r.quarterEnd,
    status: r.status,
    runAt: r.runAt,
    summary: r.summary,
    checks: [...r.checks].sort((a, b) => order[a.status] - order[b.status]).map(c => ({
      key: c.key,
      check: c.label,
      ...(c.subject ? { subject: c.subject } : {}),
      status: c.status,
      a: c.a,
      b: c.b,
      ...(c.difference != null ? { difference: c.difference } : {}),
      ...(c.cause ? { cause: c.cause } : {}),
      ...(c.explanation ? { explanation: c.explanation } : {}),
    })),
    holdings: r.holdings,
  }
}

export const LETTER_RECONCILIATION_HANDLERS: Record<string, AgentToolHandler> = {
  letter_reconciliation: async (ctx: AgentToolContext, input: Record<string, unknown>) => {
    const vehicle = await vehicleOf(ctx)
    const quarterEnd = quarterEndOf(input)
    const run = unwrap(await runReconciliation(ctx.admin, { fundId: ctx.fundId, userId: ctx.userId }, vehicle, {
      quarterEnd,
      outsideLedgers: Array.isArray(input?.outside_ledgers) ? input.outside_ledgers as any : undefined,
      administrator: (input?.administrator as any) ?? null,
      pullAdministrator: input?.pull_administrator !== false,
    }))
    const settings = await loadLetterCheckSettings(ctx.admin, ctx.fundId, vehicle.id)
    return {
      ...presentRun(run),
      figureSet: run.figureSet,
      mode: settings.mode,
      next: run.status === 'passed'
        ? `Reconciled. The figures are frozen (set ${run.figureSet?.hash.slice(0, 12) ?? '—'}); lp_letter_brief now reads them, and the draft records the set.`
        : 'Show the person each open break with both sides and their sources. Fix what is wrong in the books (or the outside ledger) and run ' +
          'again; for a difference the person says is right, record their reason with explain_reconciliation_break. ' +
          (settings.mode === 'required'
            ? 'This vehicle requires the checks: a letter cannot be marked final until nothing is open.'
            : 'This vehicle is advisory: the letter can still be drafted and marked final, and its review flags will say it is unreconciled.'),
    }
  },

  letter_reconciliation_result: async (ctx: AgentToolContext, input: Record<string, unknown>) => {
    const vehicle = await vehicleOf(ctx)
    const quarterEnd = quarterEndOf(input)
    const run = await latestReconciliation(ctx.admin, ctx.fundId, vehicle, quarterEnd)
    if (!run) return { vehicle: vehicle.name, quarterEnd, reconciliation: null, next: 'Not reconciled yet: run letter_reconciliation.' }
    const changesSince = await figureChanges(ctx.admin, ctx.fundId, vehicle, quarterEnd, run.runAt).catch(() => [])
    return {
      ...presentRun(run),
      changesSinceRun: changesSince,
      ...(changesSince.length ? { next: 'The books changed after this run: run letter_reconciliation again.' } : {}),
    }
  },

  explain_reconciliation_break: async (ctx: AgentToolContext, input: Record<string, unknown>) => {
    const vehicle = await vehicleOf(ctx)
    const quarterEnd = quarterEndOf(input)
    const r = unwrap(await explainBreak(ctx.admin, { fundId: ctx.fundId, userId: ctx.userId }, vehicle, {
      quarterEnd, checkKey: input?.check_key, note: input?.note,
    }))
    const open = r.reconciliation.checks.filter(c => c.status === 'open').length
    return {
      vehicle: vehicle.name, quarterEnd, saved: true, status: r.reconciliation.status, open,
      figureSet: r.figureSet,
      next: open ? `${open} break${open === 1 ? '' : 's'} still open.` : 'Nothing is open: the figures are frozen and the letter can be drafted from them.',
    }
  },

  letter_figure_set: async (ctx: AgentToolContext, input: Record<string, unknown>) => {
    const vehicle = await vehicleOf(ctx)
    const quarterEnd = quarterEndOf(input)
    const set = typeof input?.figure_set_id === 'string'
      ? await getFigureSet(ctx.admin, ctx.fundId, input.figure_set_id)
      : await latestFigureSet(ctx.admin, ctx.fundId, vehicle.id, quarterEnd)
    if (!set || set.vehicleId !== vehicle.id) {
      return { vehicle: vehicle.name, quarterEnd, figureSet: null, next: 'No figure set: one is frozen when letter_reconciliation passes, or once every break is explained.' }
    }
    const changesSince = await figureSetChanges(ctx.admin, ctx.fundId, vehicle, set)
    return {
      vehicle: vehicle.name, quarterEnd: set.quarterEnd,
      figureSet: { id: set.id, hash: set.hash, frozenAt: set.frozenAt, reconciliationId: set.reconciliationId, stale: changesSince.length > 0 },
      changesSince,
      figures: { vehicle: set.figures.vehicle, holdings: set.figures.holdings },
    }
  },

  letter_check_settings: async (ctx: AgentToolContext) => {
    const vehicle = await vehicleOf(ctx)
    return { vehicle: vehicle.name, ...(await loadLetterCheckSettings(ctx.admin, ctx.fundId, vehicle.id)) }
  },

  letter_check_settings_save: async (ctx: AgentToolContext, input: Record<string, unknown>) => {
    const vehicle = await vehicleOf(ctx)
    const saved = unwrap(await saveLetterCheckSettings(ctx.admin, { fundId: ctx.fundId, userId: ctx.userId }, vehicle.id, input ?? {}))
    return { vehicle: vehicle.name, saved: true, ...saved }
  },
}
