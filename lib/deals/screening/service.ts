// The fund's screening skill and the screens run with it: stored, queued, run and saved here, so the
// Settings page, the deal page, the background worker and the agent tools share one path.
//
// Every inbound deal is screened as it arrives (lib/pipeline/processDeal.ts queues it), whatever the
// door: forwarded email, the public form, a deal added in the app or over MCP. The work runs on the
// deal-screen worker (app/api/cron/deal-screen), started at once and swept by the daily tick, so an
// inbound webhook never waits on a model call.

import { proposeAffinityWrite } from '@/lib/deals/affinity/service'
import crypto from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { kickCron } from '@/lib/cron/kick'
import { fundHasAIKey, noKeyMessage } from '@/lib/ai/keyless'
import { dbFail, done, fail, type Outcome } from '@/lib/service-outcome'
import {
  normaliseSkillBundle, skillHasScripts,
  type ScreenDoor, type ScreenResult, type SkillBundle, type SkillFile,
} from './skill'

type Db = SupabaseClient

export interface StoredSkill {
  id: string
  fundId: string
  version: number
  name: string
  description: string | null
  skillMd: string
  files: SkillFile[]
  hasScripts: boolean
  anthropicSkillId: string | null
  anthropicKeyHash: string | null
  createdBy: string | null
  createdAt: string
}

function toSkill(row: any): StoredSkill {
  const files = Array.isArray(row.files) ? (row.files as SkillFile[]) : []
  return {
    id: row.id, fundId: row.fund_id, version: row.version, name: row.name, description: row.description ?? null,
    skillMd: row.skill_md, files, hasScripts: skillHasScripts(files),
    anthropicSkillId: row.anthropic_skill_id ?? null, anthropicKeyHash: row.anthropic_key_hash ?? null,
    createdBy: row.created_by ?? null, createdAt: row.created_at,
  }
}

/** The skill new deals are screened with: the newest active version, or null (no screening). */
export async function loadActiveSkill(admin: Db, fundId: string): Promise<StoredSkill | null> {
  const { data, error } = await (admin as any)
    .from('deal_screening_skills').select('*').eq('fund_id', fundId).eq('active', true)
    .order('version', { ascending: false }).limit(1).maybeSingle()
  // Before the migration the table is missing: no skill, so no screening.
  if (error || !data) return null
  return toSkill(data)
}

export async function listSkillVersions(admin: Db, fundId: string): Promise<Array<Pick<StoredSkill, 'id' | 'version' | 'name' | 'createdAt' | 'createdBy'> & { active: boolean }>> {
  const { data } = await (admin as any)
    .from('deal_screening_skills').select('id, version, name, active, created_at, created_by')
    .eq('fund_id', fundId).order('version', { ascending: false }).limit(20)
  return ((data as any[]) ?? []).map(r => ({ id: r.id, version: r.version, name: r.name, active: !!r.active, createdAt: r.created_at, createdBy: r.created_by ?? null }))
}

/** Save an uploaded skill as the next version and make it the one in use. */
export async function saveScreeningSkill(
  admin: Db, ctx: { fundId: string; userId: string }, input: { skillMd: string; files?: SkillFile[] },
): Promise<Outcome<{ id: string; version: number; name: string; hasScripts: boolean }>> {
  const checked = normaliseSkillBundle(input)
  if (!checked.ok) return fail(400, checked.error)
  const b: SkillBundle = checked.bundle
  const db = admin as any
  const { data: last } = await db.from('deal_screening_skills').select('version').eq('fund_id', ctx.fundId)
    .order('version', { ascending: false }).limit(1).maybeSingle()
  const version = ((last as any)?.version ?? 0) + 1
  const { data, error } = await db.from('deal_screening_skills').insert({
    fund_id: ctx.fundId, version, name: b.name, description: b.description, skill_md: b.skillMd, files: b.files,
    active: true, created_by: ctx.userId,
  }).select('id').single()
  if (error || !data) return dbFail(error, 'deal-screening-skill-save')
  // One version in use at a time; the earlier ones stay for the screens that name them.
  await db.from('deal_screening_skills').update({ active: false }).eq('fund_id', ctx.fundId).neq('id', (data as any).id)
  return done({ id: (data as any).id, version, name: b.name, hasScripts: skillHasScripts(b.files) })
}

/** Stop screening new deals (the versions stay, so past screens still say what they ran). */
export async function turnOffScreeningSkill(admin: Db, fundId: string): Promise<Outcome<{ off: true }>> {
  const { error } = await (admin as any).from('deal_screening_skills').update({ active: false }).eq('fund_id', fundId)
  if (error) return dbFail(error, 'deal-screening-skill-off')
  return done({ off: true })
}

// ── Deal owner ──────────────────────────────────────────────────────────────

/**
 * The team member a deal came to: the member named (the forwarder of an email, the person who added
 * it), if they belong to this fund, else the fund's default owner, else nobody.
 */
export async function resolveDealOwner(admin: Db, fundId: string, memberUserId: string | null | undefined): Promise<string | null> {
  const db = admin as any
  if (memberUserId) {
    const { data } = await db.from('fund_members').select('user_id').eq('fund_id', fundId).eq('user_id', memberUserId).maybeSingle()
    if (data) return memberUserId
  }
  const { data: s, error } = await db.from('fund_settings').select('deal_default_owner_id').eq('fund_id', fundId).maybeSingle()
  if (error) return null
  const fallback = (s as any)?.deal_default_owner_id as string | null
  if (!fallback) return null
  // A default owner who has since left the fund owns nothing new.
  const { data: still } = await db.from('fund_members').select('user_id').eq('fund_id', fundId).eq('user_id', fallback).maybeSingle()
  return still ? fallback : null
}

/** Set the fund's default owner (a member of the fund) or clear it. */
export async function setDefaultDealOwner(admin: Db, fundId: string, userId: string | null): Promise<Outcome<{ defaultOwnerId: string | null }>> {
  const db = admin as any
  if (userId) {
    const { data } = await db.from('fund_members').select('user_id').eq('fund_id', fundId).eq('user_id', userId).maybeSingle()
    if (!data) return fail(400, 'The default owner must be a member of this fund.')
  }
  const { error } = await db.from('fund_settings').update({ deal_default_owner_id: userId }).eq('fund_id', fundId)
  if (error) return dbFail(error, 'deal-default-owner')
  return done({ defaultOwnerId: userId })
}

// ── Queue ───────────────────────────────────────────────────────────────────

export interface QueueOptions {
  door: Exclude<ScreenDoor, 'assistant'>
  requestedBy?: string | null
  /** A person asked: queue it again even if a screen already ran with this skill. */
  force?: boolean
}

/**
 * Put a deal on the screening queue. Automatic queueing (a new deal) is silent when the fund has no
 * skill or no AI key: the deal just carries no screen, and an assistant can screen it with
 * deals_screening_skill + deals_save_screen. A person asking gets the reason instead.
 */
export async function queueDealScreen(
  admin: Db, fundId: string, dealId: string, opts: QueueOptions,
): Promise<Outcome<{ queued: boolean; already?: boolean; screen_status: string | null; reason?: string }>> {
  const db = admin as any
  const skill = await loadActiveSkill(admin, fundId)
  if (!skill) {
    const reason = 'This fund has no screening skill. Upload one in Settings → Deal screening.'
    return opts.door === 'automatic' ? done({ queued: false, screen_status: null, reason }) : fail(400, reason)
  }
  if (!(await fundHasAIKey(admin, fundId))) {
    const reason = noKeyMessage('deal_screening', 'run the screening skill')
    if (opts.door === 'automatic') {
      await db.from('inbound_deals').update({ screen_status: 'skipped', screen_error: reason }).eq('id', dealId).eq('fund_id', fundId)
      return done({ queued: false, screen_status: 'skipped', reason })
    }
    return fail(400, reason)
  }
  const { data: deal } = await db.from('inbound_deals').select('id, screen_status').eq('id', dealId).eq('fund_id', fundId).maybeSingle()
  if (!deal) return fail(404, 'Not found')
  const status = (deal as any).screen_status as string | null
  if (status === 'pending' || status === 'running') return done({ queued: true, already: true, screen_status: status })
  if (status === 'done' && !opts.force) return done({ queued: false, already: true, screen_status: status })

  const { error } = await db.from('inbound_deals').update({
    screen_status: 'pending', screen_error: null, screen_attempts: 0,
    screen_door: opts.door, screen_requested_by: opts.requestedBy ?? null,
  }).eq('id', dealId).eq('fund_id', fundId)
  if (error) return dbFail(error, 'deal-screen-queue')
  await kickCron('deal-screen')
  return done({ queued: true, screen_status: 'pending' })
}

// ── Save ────────────────────────────────────────────────────────────────────

export interface SaveScreenInput {
  result: ScreenResult
  door: ScreenDoor
  runBy: string | null
  runner: 'text' | 'skills_api' | 'assistant'
  skill: Pick<StoredSkill, 'id' | 'version'> | null
  model?: string | null
}

/**
 * Record a screen on a deal: the screen row, the deal's latest screen, and its fit score (so the Deals
 * page filters and the research bar keep working on the fund's usual scale).
 */
export async function saveDealScreen(admin: Db, fundId: string, dealId: string, input: SaveScreenInput): Promise<Outcome<{ screenId: string }>> {
  const db = admin as any
  const r = input.result
  const { data, error } = await db.from('deal_screens').insert({
    fund_id: fundId, deal_id: dealId, skill_id: input.skill?.id ?? null, skill_version: input.skill?.version ?? null,
    door: input.door, run_by: input.runBy, runner: input.runner,
    verdict: r.verdict, fit_score: r.fitScore, summary: r.summary || null, report_md: r.reportMd || null,
    fields: r.fields, affinity: r.affinity, model: input.model ?? null,
  }).select('id').single()
  if (error || !data) return dbFail(error, 'deal-screen-save')
  const screenId = (data as any).id as string
  const now = new Date().toISOString()
  const { error: upErr } = await db.from('inbound_deals').update({
    latest_screen_id: screenId, screen_status: 'done', screen_error: null, screened_at: now,
    ...(r.fitScore ? { thesis_fit_score: r.fitScore } : {}),
    updated_at: now,
  }).eq('id', dealId).eq('fund_id', fundId)
  if (upErr) return dbFail(upErr, 'deal-screen-save-deal')
  // What the screen writes to the fund's Affinity, proposed for approval (quiet when off).
  await proposeAffinityWrite(admin, fundId, dealId, screenId).catch(() => null)
  return done({ screenId })
}

/** The deal's latest screen and its queue state, for the deal page and deals_screen_status. */
export async function loadDealScreen(admin: Db, fundId: string, dealId: string) {
  const db = admin as any
  const { data: deal } = await db.from('inbound_deals')
    .select('id, screen_status, screen_error, screened_at, latest_screen_id, owner_user_id')
    .eq('id', dealId).eq('fund_id', fundId).maybeSingle()
  if (!deal) return null
  const d = deal as any
  let screen: any = null
  if (d.latest_screen_id) {
    const { data } = await db.from('deal_screens').select('*').eq('id', d.latest_screen_id).eq('fund_id', fundId).maybeSingle()
    screen = data ?? null
  }
  const { count } = await db.from('deal_screens').select('id', { count: 'exact', head: true }).eq('deal_id', dealId).eq('fund_id', fundId)
  return {
    status: (d.screen_status ?? null) as string | null,
    error: d.screen_error ?? null,
    screenedAt: d.screened_at ?? null,
    ownerUserId: d.owner_user_id ?? null,
    runs: count ?? 0,
    screen: screen ? {
      id: screen.id, verdict: screen.verdict, fitScore: screen.fit_score, summary: screen.summary, reportMd: screen.report_md,
      fields: screen.fields ?? {}, affinity: screen.affinity ?? null, door: screen.door, runner: screen.runner,
      skillVersion: screen.skill_version, model: screen.model, runBy: screen.run_by ?? null, createdAt: screen.created_at,
    } : null,
  }
}

/** A hash of an API key, to tell whether an uploaded skill copy belongs to the key in use now. */
export function keyHash(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)
}
