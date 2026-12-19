// Handlers for the INBOUND DEALS agent tools (top-of-funnel screening).
//
// The writes call lib/deals/service.ts, the functions behind the Deals page's own routes, so a deal
// created or moved from chat is checked and stored exactly like one made there.
//
// See deals-tools-manifest.ts for why these are named `deals_*_inbound` and kept
// distinct from the `diligence_*` tools: they are different tables at different stages of
// the same funnel, and conflating them silently answers the wrong question.

import {
  affinityListFields, listAffinityWrites, loadWriteSettings, postAffinityWrite, rejectAffinityWrite, saveWriteSettings,
} from '@/lib/deals/affinity/service'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import type { AccessContext } from '@/lib/access/effective'
import { canSeeVehicle, visibleVehicleIds } from '@/lib/access/scope'
import { parseUpdateFiles } from '@/lib/company-updates/submit'
import { createManualDeal, MAX_DEAL_FILE_BYTES, MAX_DEAL_FILES, promoteInboundDeal, queueDealResearch, updateInboundDeal } from '@/lib/deals/service'
import { readStagedUploads, removeStaged } from '@/lib/uploads/signed-upload'
import { unwrap } from '@/lib/service-outcome'
import { loadActiveSkill, loadDealScreen, queueDealScreen, saveDealScreen, saveScreeningSkill, setDefaultDealOwner, turnOffScreeningSkill } from '@/lib/deals/screening/service'
import { loadDealMaterials } from '@/lib/deals/screening/run'
import { OUTPUT_CONTRACT, parseScreenResult } from '@/lib/deals/screening/skill'
import {
  createIntakeSource, deleteIntakeSource, intakeUrl, lastPostKeys, listIntakeSources, recentIntakeEvents, rotateIntakeToken, updateIntakeSource,
} from '@/lib/deals/intake/service'
import { cronBaseUrl } from '@/lib/cron/kick'
import { fundMemberId, visibleVehicleId } from './refs'
import { jobHandle, jobRecordId } from './jobs'

const LIST_COLUMNS =
  'id, company_name, company_url, company_domain, founder_name, founder_email, intro_source, referrer_name, ' +
  'thesis_fit_score, stage, industry, raise_amount, status, promoted_diligence_id, created_at'

export async function resolveInboundDeal(admin: SupabaseClient, fundId: string, ref: string, access: AccessContext): Promise<any> {
  if (!ref) throw new Error('An inbound deal id or company name is required')
  // Only deals owned by one of the caller's entities (unassigned ones: unscoped callers only).
  const mine = (d: any) => canSeeVehicle(access, d.vehicle_id ?? null)

  const { data: byId } = await (admin as any)
    .from('inbound_deals').select('*').eq('fund_id', fundId).eq('id', ref).maybeSingle()
  if (byId && mine(byId)) return byId

  const { data } = await (admin as any)
    .from('inbound_deals').select('*').eq('fund_id', fundId).ilike('company_name', ref)
  const rows = ((data as any[]) ?? []).filter(mine)
  if (rows.length === 1) return rows[0]
  if (rows.length > 1) {
    // Genuinely common here: the same company pitches twice. `prior_deal_id` chains them,
    // so the newest is almost certainly the one meant — but say so rather than assume.
    const newest = rows.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
    throw new Error(
      `"${ref}" matches ${rows.length} inbound deals (the company has pitched more than once). ` +
      `The most recent is ${newest.id} (${newest.created_at}). Pass an id.`
    )
  }

  const { data: fuzzy } = await (admin as any)
    .from('inbound_deals').select('*').eq('fund_id', fundId).ilike('company_name', `%${ref}%`).limit(25)
  const near = ((fuzzy as any[]) ?? []).filter(mine).slice(0, 5).map(d => d.company_name)
  throw new Error(
    near.length > 0
      ? `No inbound deal for "${ref}". Did you mean: ${near.join(', ')}?`
      : `No inbound deal for "${ref}" in this fund.`
  )
}

export const DEALS_HANDLERS: Record<string, AgentToolHandler> = {
  deals_list_inbound: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const limit = Math.min(Number(input?.limit ?? 100), 500)
    let q = (admin as any)
      .from('inbound_deals')
      .select(LIST_COLUMNS)
      .eq('fund_id', fundId)
      .order('created_at', { ascending: false })
      .limit(limit)

    // The caller's entities only. Filtered only for a scoped caller: vehicle_id exists once the
    // entity migration has run, and before it every caller is unscoped.
    const vehicleIds = visibleVehicleIds(access)
    if (vehicleIds !== null) q = q.in('vehicle_id', vehicleIds)
    if (input?.status) q = q.eq('status', String(input.status))
    if (input?.fit_score) q = q.eq('thesis_fit_score', String(input.fit_score))
    if (input?.intro_source) q = q.eq('intro_source', String(input.intro_source))

    const { data } = await q
    let rows = ((data as any[]) ?? [])
    if (input?.q) {
      const needle = String(input.q).toLowerCase()
      rows = rows.filter(d =>
        String(d.company_name ?? '').toLowerCase().includes(needle) ||
        String(d.founder_name ?? '').toLowerCase().includes(needle)
      )
    }

    return rows.map(d => ({
      id: d.id,
      company: d.company_name,
      url: d.company_url,
      founder: d.founder_name,
      intro_source: d.intro_source,
      referrer: d.referrer_name,
      thesis_fit: d.thesis_fit_score,
      stage: d.stage,          // the COMPANY's funding stage, not a pipeline position
      industry: d.industry,
      raise: d.raise_amount,
      status: d.status,
      in_diligence: !!d.promoted_diligence_id,
      diligence_deal_id: d.promoted_diligence_id ?? null,
      created_at: d.created_at,
    }))
  },

  deals_inbound_detail: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, String(input?.deal ?? ''), access)

    const { data: email } = await (admin as any)
      .from('inbound_emails')
      .select('from_address, subject, received_at, raw_payload')
      .eq('id', deal.email_id)
      .eq('fund_id', fundId)
      .maybeSingle()

    // Not analysed yet (the fund has no server AI key, or the analyzer failed): hand the caller what
    // the analyzer would have read, so it can write the analysis back with deals_update_inbound.
    let toAnalyse: Record<string, unknown> | undefined
    if (!deal.thesis_fit_score) {
      const { data: settings } = await (admin as any).from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle()
      toAnalyse = {
        pitch: String((email as any)?.raw_payload?.TextBody ?? '').slice(0, 12_000),
        attachments: (((email as any)?.raw_payload?.Attachments ?? []) as { Name?: string }[]).map(a => a.Name).filter(Boolean),
        fund_thesis: (settings as any)?.deal_thesis ?? null,
        screening_guidance: (settings as any)?.deal_screening_prompt ?? null,
        then: 'deals_update_inbound with company_summary, thesis_fit_analysis, thesis_fit_score, stage, industry, raise_amount',
      }
    }

    // The pitch and its attachments as text (a deck's text included), so the caller can screen it.
    const materials = await loadDealMaterials(admin, fundId, deal.id, { withBinary: false }).catch(() => null)
    const screen = await loadDealScreen(admin, fundId, deal.id).catch(() => null)

    return {
      id: deal.id,
      company: deal.company_name,
      owner_user_id: deal.owner_user_id ?? null,
      url: deal.company_url,
      domain: deal.company_domain,
      founder: deal.founder_name,
      founder_email: deal.founder_email,
      co_founders: deal.co_founders ?? [],
      intro_source: deal.intro_source,
      referrer: deal.referrer_name ? { name: deal.referrer_name, email: deal.referrer_email } : null,
      summary: deal.company_summary,
      thesis_fit: deal.thesis_fit_score,
      thesis_fit_analysis: deal.thesis_fit_analysis,
      stage: deal.stage,
      industry: deal.industry,
      raise: deal.raise_amount,
      status: deal.status,
      research: deal.research_status
        ? {
            status: deal.research_status,
            summary: deal.research_summary ?? null,
            findings: deal.research_findings ?? [],
            sources: deal.research_sources ?? [],
            researched_at: deal.researched_at ?? null,
          }
        : null,
      // The bridge into the other half of the funnel — hand this id to the diligence tools.
      promoted_to_diligence: deal.promoted_diligence_id ?? null,
      source_email: email
        ? { from: (email as any).from_address, subject: (email as any).subject, received_at: (email as any).received_at }
        : null,
      created_at: deal.created_at,
      screen: screen?.screen ? { status: screen.status, ...screen.screen } : screen?.status ? { status: screen.status, error: screen.error } : null,
      attachments: materials?.attachments.map(a => ({
        filename: a.filename, content_type: a.contentType,
        text: a.skipped ? null : a.text.slice(0, 30_000) || null,
        ...(a.skipped ? { note: 'Not readable as text.' } : !a.text && a.contentType === 'application/pdf' ? { note: 'A scanned PDF with no text layer.' } : {}),
      })) ?? [],
      ...(toAnalyse ? { to_analyse: toAnalyse } : {}),
    }
  },

  deals_create_inbound: async ({ admin, fundId, access, userId, origin }: AgentToolContext, input: any) => {
    const actor = requireUser(userId)
    const vehicleRef = str(input?.vehicle)
    const vehicleId = vehicleRef ? await visibleVehicleId(admin, access, vehicleRef) : null
    const { data: u } = await (admin as any).auth.admin.getUserById(actor)
    // A deck PUT to deals_deck_upload_url's staging URL comes back as bytes, as the form's would.
    const staged = await readStagedUploads(admin, fundId, 'deal', input?.uploaded_files, { maxFiles: MAX_DEAL_FILES, maxBytes: MAX_DEAL_FILE_BYTES })
    const out = unwrap(await createManualDeal(admin, { fundId, userId: actor, userEmail: u?.user?.email ?? null, access }, {
      companyName: str(input?.company_name),
      founderName: str(input?.founder_name),
      founderEmail: str(input?.founder_email),
      pitch: str(input?.pitch),
      companyUrl: str(input?.company_url),
      introSource: str(input?.intro_source),
      referrerName: str(input?.referrer_name),
      referrerEmail: str(input?.referrer_email),
      vehicleId,
      files: [...parseUpdateFiles(input?.files), ...staged.map(f => ({ name: f.name, type: f.type, bytes: f.bytes }))],
    }))
    // Stored under the deal's email now: the staged copies are done with.
    await removeStaged(admin, staged.map(f => f.storagePath))
    const { data: deal } = out.dealId
      ? await (admin as any).from('inbound_deals').select('company_name, thesis_fit_score, status').eq('id', out.dealId).eq('fund_id', fundId).maybeSingle()
      : { data: null }
    return {
      dealId: out.dealId,
      company: deal?.company_name ?? str(input?.company_name),
      thesis_fit: deal?.thesis_fit_score ?? null,
      status: deal?.status ?? null,
      url: out.dealId ? `${(origin ?? '').replace(/\/$/, '')}/deals/${out.dealId}` : null,
      ...(out.analysed ? {} : {
        note: 'Saved without analysis: this fund has no server AI key. Read the fund\'s thesis and this pitch, then write the ' +
          'analysis with deals_update_inbound (company_summary, thesis_fit_analysis, thesis_fit_score, stage, industry, raise_amount).',
      }),
    }
  },

  deals_update_inbound: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const vehicleRef = str(input?.vehicle)
    const assigned = typeof input?.assigned_to === 'string' ? input.assigned_to.trim() : undefined
    const out = unwrap(await updateInboundDeal(admin, access, deal.id, {
      status: input?.status,
      vehicleId: vehicleRef ? await visibleVehicleId(admin, access, vehicleRef) : undefined,
      assignedTo: assigned === undefined ? undefined : assigned === '' ? null : await fundMemberId(admin, fundId, assigned),
      analysis: {
        companySummary: input?.company_summary,
        thesisFitAnalysis: input?.thesis_fit_analysis,
        thesisFitScore: input?.thesis_fit_score,
        stage: input?.stage,
        industry: input?.industry,
        raiseAmount: input?.raise_amount,
      },
      research: input?.research && typeof input.research === 'object' ? input.research : undefined,
    }))
    return { dealId: deal.id, company: deal.company_name, updated: out.updated }
  },

  deals_research_inbound: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const out = unwrap(await queueDealResearch(admin, fundId, deal.id))
    return { dealId: deal.id, company: deal.company_name, ...out, job: jobHandle('deal_research', deal.id, out.research_status) }
  },

  deals_research_status: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const ref = input?.job_id ? jobRecordId('deal_research', input.job_id) : str(input?.deal)
    const deal = await resolveInboundDeal(admin, fundId, ref, access)
    if (!deal.research_status) return { dealId: deal.id, company: deal.company_name, job: null, note: 'No research has been queued for this deal. Start it with deals_research_inbound.' }
    const job = jobHandle('deal_research', deal.id, deal.research_status)
    return {
      dealId: deal.id, company: deal.company_name, job,
      error: job.status === 'failed' ? deal.research_error ?? null : null,
      research: job.status === 'done' ? deal.research_output ?? null : null,
    }
  },

  deals_screen: async ({ admin, fundId, access, userId }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const out = unwrap(await queueDealScreen(admin, fundId, deal.id, { door: 'mcp', requestedBy: requireUser(userId), force: true }))
    return { dealId: deal.id, company: deal.company_name, ...out, job: jobHandle('deal_screen', deal.id, out.screen_status ?? 'pending') }
  },

  deals_screen_status: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const ref = input?.job_id ? jobRecordId('deal_screen', input.job_id) : str(input?.deal)
    const deal = await resolveInboundDeal(admin, fundId, ref, access)
    const state = await loadDealScreen(admin, fundId, deal.id)
    if (!state?.status && !state?.screen) {
      return { dealId: deal.id, company: deal.company_name, job: null, note: 'This deal has not been screened. Start it with deals_screen, or run the skill yourself (deals_screening_skill).' }
    }
    const job = jobHandle('deal_screen', deal.id, state.status ?? 'done')
    return {
      dealId: deal.id, company: deal.company_name, job,
      error: state.status === 'failed' || state.status === 'skipped' ? state.error : null,
      screen: state.screen,
    }
  },

  deals_screening_skill: async ({ admin, fundId }: AgentToolContext) => {
    const skill = await loadActiveSkill(admin, fundId)
    if (!skill) return { skill: null, note: 'This fund has no screening skill. An admin uploads one in Settings → Deal screening.' }
    const { data: settings } = await (admin as any).from('fund_settings').select('deal_thesis').eq('fund_id', fundId).maybeSingle()
    const { data: owner } = await (admin as any).from('fund_settings').select('deal_default_owner_id').eq('fund_id', fundId).maybeSingle()
    return {
      default_owner_user_id: (owner as any)?.deal_default_owner_id ?? null,
      skill: { name: skill.name, version: skill.version, description: skill.description, skill_md: skill.skillMd, files: skill.files, has_scripts: skill.hasScripts },
      fund_thesis: (settings as any)?.deal_thesis ?? null,
      output_contract: OUTPUT_CONTRACT,
      then: 'Read the deal with deals_inbound_detail, follow the skill, then save with deals_save_screen (verdict, fit_score, summary, report_markdown, fields, affinity).',
    }
  },

  deals_screening_skill_save: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const by = requireUser(userId)
    const out: Record<string, unknown> = {}
    if (input?.turn_off === true) out.turned_off = unwrap(await turnOffScreeningSkill(admin, fundId)).off
    if (typeof input?.skill_md === 'string' && input.skill_md.trim()) {
      const files = Array.isArray(input.files)
        ? input.files.filter((f: any) => f && typeof f.path === 'string' && typeof f.content === 'string').map((f: any) => ({ path: f.path, content: f.content }))
        : []
      out.saved = unwrap(await saveScreeningSkill(admin, { fundId, userId: by }, { skillMd: input.skill_md, files }))
    }
    if (typeof input?.default_owner === 'string') {
      const ref = input.default_owner.trim()
      const id = ref ? await fundMemberId(admin, fundId, ref) : null
      out.default_owner_user_id = unwrap(await setDefaultDealOwner(admin, fundId, id)).defaultOwnerId
    }
    if (Object.keys(out).length === 0) throw new Error('Pass skill_md, turn_off or default_owner.')
    return out
  },

  deals_intake_sources: async ({ admin, fundId }: AgentToolContext) => {
    const sources = await listIntakeSources(admin, fundId)
    return {
      sources: await Promise.all(sources.map(async s => ({
        id: s.id, name: s.name, active: s.active, field_map: s.fieldMap, exclude: s.exclude, default_owner_user_id: s.defaultOwnerId,
        last_received_at: s.lastReceivedAt, recent: await recentIntakeEvents(admin, fundId, s.id, 10),
        last_post_keys: await lastPostKeys(admin, fundId, s.id),
      }))),
    }
  },

  deals_intake_source_save: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const by = requireUser(userId)
    const url = (token: string) => intakeUrl(cronBaseUrl() ?? '', token)
    const owner = typeof input?.default_owner === 'string'
      ? (input.default_owner.trim() ? await fundMemberId(admin, fundId, input.default_owner) : null)
      : undefined
    const ref = str(input?.source)
    if (!ref) {
      const out = unwrap(await createIntakeSource(admin, { fundId, userId: by }, { name: str(input?.name), fieldMap: input?.field_map, exclude: input?.exclude, defaultOwnerId: owner ?? null }))
      return { source: out.source, url: url(out.token), note: 'Give this URL to the sending tool as its webhook. It is not shown again.' }
    }
    const all = await listIntakeSources(admin, fundId)
    const source = all.find(s => s.id === ref) ?? all.find(s => s.name.toLowerCase() === ref.toLowerCase())
    if (!source) throw new Error(`No intake webhook "${ref}". Sources: ${all.map(s => s.name).join(', ') || 'none'}.`)
    if (input?.delete === true) return unwrap(await deleteIntakeSource(admin, fundId, source.id))
    const result: Record<string, unknown> = {}
    if (input?.name !== undefined || input?.field_map !== undefined || input?.exclude !== undefined || owner !== undefined || typeof input?.active === 'boolean') {
      result.source = unwrap(await updateIntakeSource(admin, fundId, source.id, {
        name: input?.name, fieldMap: input?.field_map, exclude: input?.exclude, defaultOwnerId: owner, active: input?.active,
      })).source
    }
    if (input?.rotate === true) {
      result.url = url(unwrap(await rotateIntakeToken(admin, fundId, source.id)).token)
      result.note = 'The old URL has stopped working. Give the sending tool this one; it is not shown again.'
    }
    if (Object.keys(result).length === 0) throw new Error('Nothing to change: pass name, field_map, exclude, default_owner, active, rotate or delete.')
    return result
  },

  deals_affinity_writes: async ({ admin, fundId, access }: AgentToolContext, input: any) => {
    const ref = str(input?.deal)
    if (ref) {
      const deal = await resolveInboundDeal(admin, fundId, ref, access)
      return { dealId: deal.id, company: deal.company_name, writes: await listAffinityWrites(admin, fundId, { dealId: deal.id, limit: 20 }) }
    }
    const status = str(input?.status) || 'proposed'
    return { writes: await listAffinityWrites(admin, fundId, { status: status === 'all' ? undefined : status, limit: 50 }) }
  },

  deals_affinity_write_decide: async ({ admin, fundId, access, userId }: AgentToolContext, input: any) => {
    const by = requireUser(userId)
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const writes = await listAffinityWrites(admin, fundId, { dealId: deal.id, limit: 50 })
    const wanted = str(input?.write_id)
    const write = wanted ? writes.find(w => w.id === wanted) : writes.find(w => ['proposed', 'failed', 'skipped'].includes(w.status))
    if (!write) throw new Error(`No Affinity write ${wanted ? `"${wanted}" ` : 'waiting '}on ${deal.company_name ?? 'this deal'}. List them with deals_affinity_writes.`)
    const writeId = write.id
    if (input?.action === 'reject') return unwrap(await rejectAffinityWrite(admin, fundId, writeId, by))
    if (input?.action === 'approve') return unwrap(await postAffinityWrite(admin, fundId, writeId, by))
    throw new Error('action must be approve or reject.')
  },

  deals_affinity_settings: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const settings = await loadWriteSettings(admin, fundId)
    const listId = Number(input?.list_id)
    const out: Record<string, unknown> = { settings }
    if (listId > 0) out.fields = unwrap(await affinityListFields(admin, requireUser(userId), listId)).fields
    return out
  },

  deals_affinity_settings_save: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const by = requireUser(userId)
    const patch: Record<string, unknown> = {}
    for (const k of ['enabled', 'auto_post', 'create_entries', 'list_id', 'write_note', 'field_map', 'status_field_id', 'status_by_source', 'owner_field_id']) {
      if (input?.[k] !== undefined) patch[k] = input[k]
    }
    if (typeof input?.writer === 'string') patch.writer_user_id = input.writer.trim() ? await fundMemberId(admin, fundId, input.writer) : null
    if (Object.keys(patch).length === 0) throw new Error('Nothing to change.')
    return unwrap(await saveWriteSettings(admin, fundId, by, patch))
  },

  deals_save_screen: async ({ admin, fundId, access, userId }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const parsed = parseScreenResult({
      verdict: input?.verdict, fit_score: input?.fit_score, summary: input?.summary,
      report_markdown: input?.report_markdown, fields: input?.fields, affinity: input?.affinity,
    })
    if (!parsed.ok) throw new Error(parsed.error)
    const skill = await loadActiveSkill(admin, fundId)
    const out = unwrap(await saveDealScreen(admin, fundId, deal.id, {
      result: parsed.result, door: 'assistant', runBy: requireUser(userId), runner: 'assistant',
      skill: skill ? { id: skill.id, version: skill.version } : null, model: null,
    }))
    return { dealId: deal.id, company: deal.company_name, screenId: out.screenId, verdict: parsed.result.verdict, fit_score: parsed.result.fitScore }
  },

  deals_promote_to_diligence: async ({ admin, fundId, access, userId }: AgentToolContext, input: any) => {
    const deal = await resolveInboundDeal(admin, fundId, str(input?.deal), access)
    const out = unwrap(await promoteInboundDeal(admin, { fundId, userId: requireUser(userId) }, deal.id))
    return { inboundDealId: deal.id, diligenceDealId: out.diligenceId, company: deal.company_name }
  },
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** A write records who made it; a credential with no person behind it cannot. */
export function requireUser(userId: string | null): string {
  if (!userId) throw new Error('This credential is not tied to a person, so it cannot make changes.')
  return userId
}
