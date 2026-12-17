// The fund's compliance profile (fund_compliance_profile): the intake answers the compliance page
// asks for, and the applicability they decide. The profile route and the MCP tools both save
// through here, so an answer given in chat validates and evaluates exactly as the form does.

import type { SupabaseClient } from '@supabase/supabase-js'
import { evaluateAll, type Applicability, type ComplianceProfile } from './applicability'

/** Allowed answers per single-choice question, as the compliance page offers them. */
export const PROFILE_OPTIONS = {
  registration_status: ['ria', 'era', 'not_registered', 'unsure'],
  aum_range: ['under_25m', '25m_100m', '100m_150m', '150m_500m', '500m_1.5b', 'over_1.5b', 'unsure'],
  fund_structure: ['lp', 'llc_partnership', 'llc_corp', 'other'],
  fundraising_status: ['actively_raising', 'closed_recent', 'closed_over_12m', 'evergreen'],
  reg_d_exemption: ['506b', '506c', 'no', 'unsure'],
  investor_state_count: ['single_state', '2_to_5', '6_to_15', '16_plus', 'unsure'],
  public_equity: ['yes_over_100m', 'yes_under_100m', 'yes_5pct_single', 'no', 'unsure'],
  cftc_activity: ['yes_with_exemption', 'yes_no_exemption', 'no', 'unsure'],
  access_person_count: ['1_to_3', '4_to_10', '11_plus'],
  has_foreign_entities: ['yes', 'no'],
  has_foreign_investors: ['yes', 'no', 'unsure'],
} as const

export const CA_NEXUS_OPTIONS = ['hq_ca', 'investors_ca', 'investments_ca', 'fundraising_ca', 'none'] as const

type SingleKey = keyof typeof PROFILE_OPTIONS
const SINGLE_KEYS = Object.keys(PROFILE_OPTIONS) as SingleKey[]
export const PROFILE_KEYS = [...SINGLE_KEYS, 'california_nexus'] as const

function pick(value: unknown, allowed: readonly string[]): string | null {
  return typeof value === 'string' && allowed.includes(value) ? value : null
}

function nexus(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && (CA_NEXUS_OPTIONS as readonly string[]).includes(v)).slice(0, 10)
    : null
}

/**
 * The whole profile from a form body: every question answered or null. An answer that is not one
 * of the options is dropped to null, as the form has always done.
 */
export function profileFromBody(body: Record<string, unknown>): ComplianceProfile {
  const out: Record<string, unknown> = {}
  for (const k of SINGLE_KEYS) out[k] = pick(body[k], PROFILE_OPTIONS[k])
  out.california_nexus = nexus(body.california_nexus)
  return out as unknown as ComplianceProfile
}

/**
 * A partial change (the MCP tool): only the questions given change. Unlike the form, an answer
 * that is not an option is refused rather than cleared, and null clears a question on purpose.
 */
export function parseProfilePatch(input: Record<string, unknown>): { patch: Partial<ComplianceProfile> } | { error: string } {
  const patch: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input)) {
    if ((SINGLE_KEYS as string[]).includes(k)) {
      const allowed = PROFILE_OPTIONS[k as SingleKey] as readonly string[]
      if (v === null) patch[k] = null
      else if (typeof v === 'string' && allowed.includes(v)) patch[k] = v
      else return { error: `${k} must be one of ${allowed.join(', ')} (or null to clear it)` }
    } else if (k === 'california_nexus') {
      if (v === null) patch[k] = null
      else if (Array.isArray(v) && v.every(x => typeof x === 'string' && (CA_NEXUS_OPTIONS as readonly string[]).includes(x))) patch[k] = Array.from(new Set(v as string[]))
      else return { error: `california_nexus must be a list drawn from ${CA_NEXUS_OPTIONS.join(', ')} (or null to clear it)` }
    } else {
      return { error: `Unknown profile field "${k}"` }
    }
  }
  return { patch: patch as Partial<ComplianceProfile> }
}

const EMPTY: ComplianceProfile = {
  registration_status: null, aum_range: null, fund_structure: null, fundraising_status: null, reg_d_exemption: null,
  investor_state_count: null, california_nexus: null, public_equity: null, cftc_activity: null,
  access_person_count: null, has_foreign_entities: null, has_foreign_investors: null,
}

/** Only the profile's questions, every one present (null when unanswered). */
export function profileAnswers(row: Record<string, unknown> | null | undefined): ComplianceProfile {
  const out: Record<string, unknown> = { ...EMPTY }
  if (row) for (const k of PROFILE_KEYS) out[k] = (row[k] as unknown) ?? null
  return out as unknown as ComplianceProfile
}

export async function loadComplianceProfile(admin: SupabaseClient, fundId: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await (admin as any).from('fund_compliance_profile').select('*').eq('fund_id', fundId).maybeSingle()
  if (error) throw new Error(error.message)
  return (data as Record<string, unknown> | null) ?? null
}

export async function saveComplianceProfile(
  admin: SupabaseClient, fundId: string, userId: string | null, profile: ComplianceProfile,
): Promise<{ data: Record<string, unknown> } | { error: { message: string; code?: string } }> {
  const now = new Date().toISOString()
  const { data, error } = await (admin as any)
    .from('fund_compliance_profile')
    .upsert({ fund_id: fundId, ...profile, completed_at: now, updated_at: now, updated_by: userId }, { onConflict: 'fund_id' })
    .select()
    .single()
  if (error) return { error }
  return { data: data as Record<string, unknown> }
}

/** The fund-level applicability setting each item's evaluation stands for, as the form saves it. */
export function settingsFromEvaluation(results: Record<string, { result: Applicability; reason: string }>) {
  return Object.entries(results).map(([itemId, { result, reason }]) => ({
    compliance_item_id: itemId,
    applies: result === 'applies' ? 'yes' : result === 'not_applicable' ? 'no' : 'unsure',
    dismissed: result === 'not_applicable',
    dismissed_reason: result === 'not_applicable' ? reason : null,
  }))
}

/**
 * Re-evaluate every item from the profile and save the fund-level settings, as the form's
 * "Update & Re-evaluate" does: an item that applies is marked so, one that does not is dismissed
 * with the reason, and the rest go back to undecided. Entity-level settings are left alone.
 */
export async function applyProfileEvaluation(admin: SupabaseClient, fundId: string, userId: string | null, profile: ComplianceProfile) {
  const results = evaluateAll(profile)
  // A rule can ship before the migration that seeds its item (the catalog is reference data each
  // install pushes itself), and a setting for an item the table lacks breaks the foreign key and
  // with it the whole upsert. Write settings only for items the database has, and say which not.
  const { data: present, error: itemsError } = await (admin as any).from('compliance_items').select('id')
  if (itemsError) throw new Error(itemsError.message)
  const known = new Set(((present as { id: string }[] | null) ?? []).map(r => r.id))
  const now = new Date().toISOString()
  const rows = settingsFromEvaluation(results).filter(s => known.has(s.compliance_item_id)).map(s => ({
    fund_id: fundId,
    portfolio_group: '',
    ...s,
    dismissed_by: s.dismissed ? userId : null,
    dismissed_at: s.dismissed ? now : null,
    updated_at: now,
  }))
  if (rows.length) {
    const { error } = await (admin as any)
      .from('compliance_fund_settings')
      .upsert(rows, { onConflict: 'fund_id,compliance_item_id,portfolio_group' })
    if (error) throw new Error(error.message)
  }
  return {
    items: Object.entries(results).filter(([item]) => known.has(item)).map(([item, r]) => ({ item, result: r.result, reason: r.reason })),
    skipped: Object.keys(results).filter(item => !known.has(item)),
  }
}
