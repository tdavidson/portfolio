// Handlers for the quarterly valuation tools (valuation-tools-manifest.ts). The work is in
// lib/portfolio/valuations.ts, shared with the Valuation support page's routes.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { lastQuarterEnd } from '@/lib/portfolio/mark-status'
import { listValuationChoices, loadValuationBrief, saveValuation, setValuationMethod, STATUS_LABEL } from '@/lib/portfolio/valuations'
import { inAppWorkflow, valuationSkillFiles, valuationSkillVersion } from '@/lib/portfolio/valuation-skill'

function periodOf(input: any): string {
  return typeof input?.period_end === 'string' && input.period_end ? input.period_end : lastQuarterEnd(new Date().toISOString().slice(0, 10))
}

export const VALUATION_HANDLERS: Record<string, AgentToolHandler> = {
  valuation_methods: async (ctx: AgentToolContext, input: any) => {
    const periodEnd = periodOf(input)
    const all = await listValuationChoices(ctx, { vehicle: typeof input?.vehicle === 'string' ? input.vehicle : null, periodEnd })
    const rows = input?.valued_only === true ? all.filter(r => r.method === 'valued') : all
    return {
      period_end: periodEnd,
      counts: { holdings: all.length, valued: all.filter(r => r.method === 'valued').length, last_round: all.filter(r => r.method === 'last_round').length },
      holdings: rows.map(r => ({
        company: r.company, company_id: r.companyId, vehicle: r.vehicle, method: r.method, method_label: r.methodLabel,
        status: r.status, status_label: r.status ? STATUS_LABEL[r.status] : null, valuation_id: r.valuationId,
        proposed_value: r.proposedValue, summary: r.summary,
      })),
      note: 'A holding with no saved choice is held at the last round. Change one with set_valuation_method.',
    }
  },

  set_valuation_method: async (ctx: AgentToolContext, input: any) => setValuationMethod(ctx, input ?? {}),

  valuation_skill: async () => ({
    skill: 'portfolio-company-valuation',
    version: valuationSkillVersion(),
    files: valuationSkillFiles(),
    in_app: inAppWorkflow(),
    next: 'Follow SKILL.md with these references. Get what the app holds from valuation_brief, save with save_valuation, and stage the mark with propose_valuation_mark.',
  }),

  valuation_brief: async (ctx: AgentToolContext, input: any) => loadValuationBrief(ctx, input ?? {}),

  save_valuation: async (ctx: AgentToolContext, input: any) => saveValuation(ctx, input ?? {}),

  // Always staged as apply_valuation_mark (the manifest's `stagesAs`), so this never runs.
  propose_valuation_mark: async () => {
    throw new Error('propose_valuation_mark is always staged for approval.')
  },
}
