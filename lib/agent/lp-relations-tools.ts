// Handlers for the LP RELATIONS tools (lp-relations-tools-manifest.ts). Each resolves names to ids
// within the caller's LP scope, then calls the function its web route calls (lib/lps/*), so the
// two doors read and write the same way.

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { loadLpScope } from '@/lib/access/lp-scope'
import { adminOnlyDenial } from '@/lib/access/admin-only'
import { unwrap } from '@/lib/service-outcome'
import { listLpMessages, replyToLpMessage, setLpMessageStatus } from '@/lib/lps/messages'
import {
  liveReportSettings, liveReportShares, saveLiveReportSettings, setLiveReportShares,
} from '@/lib/lps/live-report-settings'
import { deleteLpDocument, listLpDocuments } from '@/lib/lps/documents'
import {
  loadOnboardingChecklist, requestOnboardingItems, reviewOnboardingItem, setOnboardingKinds, type OnboardingActor,
} from '@/lib/lps/onboarding-service'
import { resolveEntity, resolveInvestor } from './lp-record-tools'

function actor(ctx: AgentToolContext): OnboardingActor {
  if (!ctx.userId) throw new Error('This needs a signed-in member; this credential has no user.')
  return { fundId: ctx.fundId, userId: ctx.userId, role: ctx.access.role }
}

async function lpScope(ctx: AgentToolContext) {
  return loadLpScope(ctx.admin, { fundId: ctx.fundId, userId: ctx.access.userId, role: ctx.access.role })
}

function requireAdmin(ctx: AgentToolContext, label: string) {
  const denied = adminOnlyDenial(ctx.access.role, label)
  if (denied) throw new Error(denied)
}

export const LP_RELATIONS_HANDLERS: Record<string, AgentToolHandler> = {
  lp_messages: async (ctx, input) => {
    const lp = await lpScope(ctx)
    const { messages, announcements } = await listLpMessages(ctx.admin, ctx.fundId, lp.investorIds)
    const status = input?.status === 'open' || input?.status === 'resolved' ? input.status : null
    return {
      messages: status ? messages.filter(m => m.status === status) : messages,
      announcements: status ? [] : announcements,
    }
  },

  lp_message_reply: async (ctx, input) => {
    const lp = await lpScope(ctx)
    return unwrap(await replyToLpMessage(
      ctx.admin, { fundId: ctx.fundId, userId: ctx.userId ?? null }, lp.investorIds,
      { replyTo: input?.message_id, body: input?.body },
    ))
  },

  lp_message_status: async (ctx, input) => {
    const lp = await lpScope(ctx)
    return unwrap(await setLpMessageStatus(ctx.admin, ctx.fundId, lp.investorIds, { id: input?.message_id, status: input?.status }))
  },

  lp_onboarding: async (ctx, input) => {
    const who = actor(ctx)
    const lp = await lpScope(ctx)
    const checklist = unwrap(await loadOnboardingChecklist(ctx.admin, who, lp))
    let entities: any[] = checklist.entities ?? []
    if (input?.lp) {
      const ref = String(input.lp)
      let ids: Set<string>
      try {
        ids = new Set([(await resolveEntity(ctx, ref)).entityId])
      } catch (entityErr) {
        // An investor's name covers each of its entities.
        const investor = await resolveInvestor(ctx.admin, ctx.fundId, ref).catch(() => { throw entityErr })
        ids = new Set(entities.filter(e => e.investorId === investor.id).map(e => e.id))
      }
      entities = entities.filter(e => ids.has(e.id))
    }
    if (input?.outstanding_only === true) {
      entities = entities.filter(e => (e.items ?? []).some((i: any) => i.status === 'outstanding' || i.status === 'rejected' || i.status === 'expired'))
    }
    return { ...checklist, entities }
  },

  lp_onboarding_review: async (ctx, input) => {
    const who = actor(ctx)
    const lp = await lpScope(ctx)
    const entity = await resolveEntity(ctx, input?.lp)
    const result = unwrap(await reviewOnboardingItem(ctx.admin, who, lp, {
      lp_entity_id: entity.entityId,
      kind: input?.kind,
      status: input?.status,
      note: input?.note,
      expires_on: input?.expires_on,
      document_id: input?.document_id,
      callback: input?.callback,
      tax: input?.tax,
    }))
    return { lp: entity.entityName, kind: input?.kind, ...result }
  },

  lp_onboarding_set_kinds: async (ctx, input) => {
    return unwrap(await setOnboardingKinds(ctx.admin, ctx.fundId, { kinds: input?.kinds }))
  },

  lp_onboarding_request: async (ctx, input) => {
    const who = actor(ctx)
    const lp = await lpScope(ctx)
    const body: Record<string, unknown> = { preview: input?.preview === true }
    if (typeof input?.message === 'string') body.message = input.message
    if (Array.isArray(input?.lps) && input.lps.length > 0) {
      const ids: string[] = []
      for (const ref of input.lps) ids.push((await resolveEntity(ctx, ref)).entityId)
      body.lp_entity_ids = ids
    }
    return unwrap(await requestOnboardingItems(ctx.admin, who, lp, body))
  },

  lp_live_report_sharing: async (ctx) => {
    requireAdmin(ctx, 'see who the live LP report is shared with')
    const ids = unwrap(await liveReportShares(ctx.admin, ctx.fundId))
    const { data } = await (ctx.admin as any).from('lp_investors').select('id, name').eq('fund_id', ctx.fundId).in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
    return { investors: ((data ?? []) as { id: string; name: string }[]).map(r => ({ id: r.id, name: r.name })) }
  },

  lp_share_live_report: async (ctx, input) => {
    requireAdmin(ctx, 'share the live LP report')
    const refs: unknown[] = Array.isArray(input?.investors) ? input.investors : []
    const investors = []
    for (const ref of refs) investors.push(await resolveInvestor(ctx.admin, ctx.fundId, String(ref)))
    const ids = unwrap(await setLiveReportShares(ctx.admin, ctx.fundId, investors.map(i => i.id)))
    return { sharedWith: investors.filter(i => ids.includes(i.id)).map(i => i.name), unpublished: ids.length === 0 }
  },

  lp_live_report_settings: async (ctx) => liveReportSettings(ctx.admin, ctx.fundId),

  set_lp_live_report_settings: async (ctx, input) => {
    const patch: { description?: unknown; footer?: unknown } = {}
    if (input && 'description' in input) patch.description = input.description
    if (input && 'footer' in input) patch.footer = input.footer
    unwrap(await saveLiveReportSettings(ctx.admin, ctx.fundId, patch))
    return { ok: true, ...(await liveReportSettings(ctx.admin, ctx.fundId)) }
  },

  lp_documents: async (ctx) => {
    const lp = await lpScope(ctx)
    const documents = unwrap(await listLpDocuments(ctx.admin, ctx.fundId, { investorIds: lp.investorIds, vehicleNames: lp.scope.vehicleNames }))
    return { documents }
  },

  lp_delete_document: async (ctx, input) => {
    requireAdmin(ctx, 'delete an LP document')
    const id = String(input?.document_id ?? '')
    // Only a document the caller can see, as lp_documents lists them.
    const lp = await lpScope(ctx)
    const visible = unwrap(await listLpDocuments(ctx.admin, ctx.fundId, { investorIds: lp.investorIds, vehicleNames: lp.scope.vehicleNames }))
    if (!visible.some((d: any) => d.id === id)) throw new Error(`No LP document ${id}.`)
    const result = unwrap(await deleteLpDocument(ctx.admin, ctx.fundId, id))
    return { deleted: true, documentId: id, title: result.title }
  },
}
