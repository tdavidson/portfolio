// Handlers for the checklist tools (checklist-tools-manifest.ts). Thin: lib/checklists decides who
// may do what, the same code the /api/checklists routes call.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import {
  listChecklists, readChecklist, reviewChecklist, runChecklistChecks, startChecklist, updateChecklistItem,
  type Checklist, type ChecklistActor,
} from '@/lib/checklists'
import { CHECKS } from '@/lib/checklists/check-catalogue'
import { STARTERS } from '@/lib/checklists/starters'
import { listTemplates, readTemplate, saveTemplate } from '@/lib/checklists/templates'
import { RECORD_TYPE_META } from '@/lib/checklists/types'
import { unwrap } from '@/lib/service-outcome'

function actor(ctx: AgentToolContext): ChecklistActor {
  return {
    access: ctx.access,
    userId: ctx.userId,
    // A staged call applied on approval came from a chat assistant.
    via: ctx.channel ?? 'mcp',
    byKey: ctx.credential?.kind === 'key',
  }
}

/** What is left, in a line the assistant can say. */
function nextFor(c: Checklist): string {
  if (c.status === 'approved') return 'Approved. Nothing is left on it.'
  const left = c.items?.filter(i => i.status === 'open' || i.status === 'flagged') ?? []
  if (left.length === 0) return 'Every item is done or not applicable. Tell the person it is ready for a reviewer, who approves it with checklist_review when they say so.'
  return `${left.length} item${left.length === 1 ? '' : 's'} left: ${left.map(i => `${i.label} (${i.key}${i.status === 'flagged' ? ', flagged' : ''})`).join('; ')}. ` +
    'Work them with checklist_update_item, with evidence; leave open what you cannot confirm from the fund\'s data.'
}

export const CHECKLIST_HANDLERS: Record<string, AgentToolHandler> = {
  checklist_templates: async (ctx, input) => {
    if (input?.template_id) return { template: unwrap(await readTemplate(ctx.admin, ctx.access, input.template_id)) }
    const templates = unwrap(await listTemplates(ctx.admin, ctx.access, { recordType: input?.record_type, includeArchived: input?.include_archived === true }))
    return {
      templates,
      recordTypes: Object.entries(RECORD_TYPE_META).map(([key, m]) => ({ key, label: m.label, subject: m.subjectHint })),
      checks: CHECKS.map(c => ({ key: c.key, label: c.label, recordTypes: c.recordTypes })),
      starters: STARTERS.map(s => ({ recordType: s.recordType, name: s.name, items: s.items.length })),
      ...(templates.length === 0 ? { next: 'The fund has no templates yet. checklist_template_save with from_starter: true creates one from the generic starter, for the person to adjust.' } : {}),
    }
  },
  checklist_template_save: async (ctx, input) => ({
    template: unwrap(await saveTemplate(ctx.admin, ctx.access, ctx.userId, input ?? {})),
    next: 'Saved. Checklists already started keep the version they began with; new ones use this one.',
  }),
  checklists: async (ctx, input) => {
    if (input?.checklist_id) {
      const checklist = unwrap(await readChecklist(ctx.admin, actor(ctx), input.checklist_id))
      return { checklist, next: nextFor(checklist) }
    }
    return {
      checklists: unwrap(await listChecklists(ctx.admin, actor(ctx), {
        recordType: input?.record_type, status: input?.status, subjectId: input?.subject_id,
        vehicle: input?.vehicle, periodEnd: input?.period_end, limit: input?.limit,
      })),
    }
  },
  checklist_start: async (ctx, input) => {
    const checklist = unwrap(await startChecklist(ctx.admin, actor(ctx), input ?? {}))
    return { checklist, next: checklist.existing ? `This checklist was already started. ${nextFor(checklist)}` : nextFor(checklist) }
  },
  checklist_update_item: async (ctx, input) => {
    const checklist = unwrap(await updateChecklistItem(ctx.admin, actor(ctx), input ?? {}))
    return { checklist, next: nextFor(checklist) }
  },
  checklist_run_checks: async (ctx, input) => {
    const checklist = unwrap(await runChecklistChecks(ctx.admin, actor(ctx), input?.checklist_id))
    return { checklist, next: `${checklist.passed} of ${checklist.ran} automatic checks pass. ${nextFor(checklist)}` }
  },
  checklist_review: async (ctx, input) => {
    const checklist = unwrap(await reviewChecklist(ctx.admin, actor(ctx), input ?? {}))
    return { checklist, next: `Recorded: ${checklist.status}.` }
  },
}
