// Publishing capital account statements to the LP portal: the request, the closed-period check, and
// the review a chat shows before staging publish_lp_statements (lib/pending-actions/lp-statements.ts).
//
// Shared by both doors: api/accounting/lp-statement/publish (the Statements page) resolves the
// period and basis and runs the same check, then renders through lp-statement-publish.ts.
//
// Reads only. Nothing here renders a PDF (lib/pdf-routes.mjs).

import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { resolvePeriod, customPeriod, type PeriodPreset, type StatementPeriod } from './statement-period'
import { resolveStatementBasis } from './statement-basis-default'
import { BASIS_LABELS, type StatementBasis } from './statement-basis'
import { lpCapitalSummary } from './capital-calls'
import { vehicleIdByName } from './vehicle-id'
import { roundCents } from './ledger'
import type { DraftFlag } from '@/lib/drafting/checks'
import { done, fail, type Outcome } from '@/lib/service-outcome'

export interface StatementPublishRequest {
  preset?: string | null
  start?: string | null
  end?: string | null
  basis?: unknown
}

const PRESETS: PeriodPreset[] = ['this_quarter', 'last_quarter', 'ytd', 'prior_year', 'itd']

/** The period and basis a publish asks for: a preset, else start/end; the basis asked for, else the vehicle's default. */
export async function resolveStatementRequest(
  admin: SupabaseClient, fundId: string, group: string, req: StatementPublishRequest,
): Promise<Outcome<{ period: StatementPeriod; basis: StatementBasis }>> {
  const preset = PRESETS.includes(req.preset as PeriodPreset) ? (req.preset as PeriodPreset) : null
  const period = preset ? resolvePeriod(preset) : customPeriod(req.start ?? null, req.end ?? null)
  const basis = await resolveStatementBasis(admin, fundId, group, req.basis)
  if (typeof basis !== 'string') return fail(400, basis.error)
  return done({ period, basis })
}

/**
 * Why a period's statements must not go out yet, or null.
 *
 * P&L only reaches capital accounts at the close, so a month that hasn't been closed publishes
 * zeroed fee, expense and gain lines, and these PDFs are stored, never re-rendered: an LP files a
 * document that can never be corrected in place. THIS entity's period, and an APPROVED one: the
 * close is prepared by one member and approved by another (close-approval.ts).
 */
export async function statementPeriodBlock(
  admin: SupabaseClient, fundId: string, vehicleId: string | null, period: StatementPeriod,
): Promise<{ code: 'not_closed' | 'not_approved'; message: string } | null> {
  if (!period.end) return null
  const { data: coveringRows } = await admin
    .from('fiscal_periods' as any)
    .select('id, status, close_reviews(status)')
    .eq('fund_id', fundId)
    .eq('vehicle_id', vehicleId)
    .eq('status', 'closed')
    .lte('period_start', period.end)
    .gte('period_end', period.end)
    .limit(1)
  const covering = ((coveringRows as any[]) ?? [])[0]
  if (!covering) {
    return {
      code: 'not_closed',
      message: `The period ending ${period.end} is not closed, so no fees, expenses or gains have reached the partners' capital accounts yet — ` +
        'every statement would show them as zero. Close the period first, or pass force: true if you really want an interim statement.',
    }
  }
  const reviews = [covering.close_reviews ?? []].flat() as { status: string }[]
  if (reviews.some(r => r.status === 'prepared')) {
    return { code: 'not_approved', message: `The close through ${period.end} has not been approved yet. A second member approves it on the Periods page; then publish.` }
  }
  return null
}

export interface StatementPublishPartner {
  lpEntityId: string
  name: string
  commitment: number
  called: number | null
  funded: number | null
  /** The LP investor the statement is shared with; null = filed, but nobody can open it. */
  investorId: string | null
}

export interface StatementPublishReview {
  vehicle: string
  period: StatementPeriod
  basis: StatementBasis
  force: boolean
  partners: StatementPublishPartner[]
  portalEnabled: boolean
  flags: DraftFlag[]
  previewToken: string
}

/**
 * The period, basis and partners, with each partner's capital figures. Inside a closed period the
 * ledger cannot change, so these stand for the statement; with force, a figure that moves still
 * changes the token.
 */
export function statementPublishFingerprint(r: Omit<StatementPublishReview, 'previewToken' | 'flags' | 'portalEnabled'>): string {
  const partners = [...r.partners]
    .sort((a, b) => a.lpEntityId.localeCompare(b.lpEntityId))
    .map(p => [p.lpEntityId, p.investorId, roundCents(p.commitment), p.called == null ? null : roundCents(p.called), p.funded == null ? null : roundCents(p.funded)])
  return createHash('sha256').update(JSON.stringify([r.vehicle, r.period.start, r.period.end, r.basis, r.force, partners])).digest('hex').slice(0, 32)
}

export async function reviewStatementPublish(
  admin: SupabaseClient,
  ctx: { fundId: string; group: string },
  req: StatementPublishRequest & { lpEntityIds?: string[] | null; force?: boolean },
): Promise<Outcome<StatementPublishReview>> {
  const resolved = await resolveStatementRequest(admin, ctx.fundId, ctx.group, req)
  if (!resolved.ok) return resolved
  const { period, basis } = resolved.value
  const force = req.force === true

  const summary = await lpCapitalSummary(admin, ctx.fundId, ctx.group)
  const requested = (req.lpEntityIds ?? []).filter(Boolean)
  const unknown = requested.filter(id => !summary.some(r => r.lpEntityId === id))
  if (unknown.length) return fail(400, `Not partners in ${ctx.group}: ${unknown.join(', ')}.`)
  const targets = requested.length ? summary.filter(r => requested.includes(r.lpEntityId)) : summary
  if (targets.length === 0) return fail(400, 'No partners in this vehicle')

  const [vehicleId, entityRes, fs] = await Promise.all([
    vehicleIdByName(admin, ctx.fundId, ctx.group),
    admin.from('lp_entities' as any).select('id, investor_id').eq('fund_id', ctx.fundId).in('id', targets.map(t => t.lpEntityId)),
    (admin as any).from('fund_settings').select('lp_portal_enabled').eq('fund_id', ctx.fundId).maybeSingle(),
  ])
  const investorByEntity = new Map<string, string | null>(
    (((entityRes as any).data as any[]) ?? []).map(e => [e.id as string, (e.investor_id ?? null) as string | null])
  )
  const partners: StatementPublishPartner[] = targets.map(t => ({
    lpEntityId: t.lpEntityId, name: t.name, commitment: t.commitment, called: t.called, funded: t.funded,
    investorId: investorByEntity.get(t.lpEntityId) ?? null,
  }))

  const flags: DraftFlag[] = []
  const block = await statementPeriodBlock(admin, ctx.fundId, vehicleId, period)
  if (block && !force) flags.push({ code: block.code, severity: 'blocker', message: block.message })
  if (block && force) {
    flags.push({ code: 'interim_statement', severity: 'warning', message: `${block.message} With force, it is published anyway as an interim statement, and that is recorded in the audit trail.` })
  }
  const portalEnabled = !!(fs as any)?.data?.lp_portal_enabled
  if (!portalEnabled) flags.push({ code: 'portal_off', severity: 'warning', message: 'The LP portal is off, so no partner can open a published statement until it is turned on.' })
  for (const p of partners.filter(p => !p.investorId)) {
    flags.push({ code: 'not_shared', severity: 'warning', subject: p.lpEntityId, message: `${p.name}: no LP investor is linked, so the statement is filed but nobody can open it.` })
  }

  const base = { vehicle: ctx.group, period, basis, force, partners }
  return done({ ...base, portalEnabled, flags, previewToken: statementPublishFingerprint(base) })
}

export function describeStatementPublish(r: StatementPublishReview): string {
  const basis = r.basis === 'fair_value' ? '' : ` (${BASIS_LABELS[r.basis]})`
  return `Publish ${r.partners.length} capital account statement${r.partners.length === 1 ? '' : 's'} for ${r.period.label}${basis} on ${r.vehicle} to the partners' LP portals` +
    (r.force ? ', as an interim statement (force)' : '') + '.'
}
