// A member's own digest settings (member_digests): the Settings page and the MCP tools both read and
// write through here, so the two doors accept the same values and refuse the same mistakes.

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  DIGEST_CHANNELS, DIGEST_PERIODS, defaultEvents, isDigestEventKey,
  type DigestChannel, type DigestEventKey, type DigestPeriod,
} from './events'

export interface DigestSetting {
  period: DigestPeriod
  enabled: boolean
  events: DigestEventKey[]
  channels: DigestChannel[]
  /** Weekly only: 0 = Sunday … 6 = Saturday (UTC). */
  weekday: number
  lastSentOn: string | null
}

export interface DigestSettingPatch {
  enabled?: unknown
  events?: unknown
  channels?: unknown
  weekday?: unknown
}

export class DigestSettingsError extends Error {}

export function defaultSetting(period: DigestPeriod): DigestSetting {
  return { period, enabled: false, events: defaultEvents(period), channels: ['email'], weekday: 1, lastSentOn: null }
}

export function isDigestPeriod(v: unknown): v is DigestPeriod {
  return typeof v === 'string' && (DIGEST_PERIODS as string[]).includes(v)
}

/** A row as stored, made safe: unknown event keys and channels dropped. */
export function settingFromRow(period: DigestPeriod, row: any | null | undefined): DigestSetting {
  if (!row) return defaultSetting(period)
  return {
    period,
    enabled: row.enabled === true,
    events: ((row.events as unknown[]) ?? []).filter(isDigestEventKey),
    channels: ((row.channels as unknown[]) ?? []).filter((c): c is DigestChannel => (DIGEST_CHANNELS as unknown[]).includes(c)),
    weekday: Number.isInteger(row.weekday) ? row.weekday : 1,
    lastSentOn: row.last_sent_on ?? null,
  }
}

/**
 * Apply a patch to the current setting. Pure, so the rules are pinned by tests. Refuses rather than
 * guesses: an unknown event or channel is an error, not silently dropped.
 */
export function applyPatch(current: DigestSetting, patch: DigestSettingPatch): DigestSetting {
  const next = { ...current }
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw new DigestSettingsError('enabled must be true or false.')
    next.enabled = patch.enabled
  }
  if (patch.events !== undefined) {
    if (!Array.isArray(patch.events)) throw new DigestSettingsError('events must be a list of event keys.')
    const bad = patch.events.filter(e => !isDigestEventKey(e))
    if (bad.length) throw new DigestSettingsError(`Unknown event${bad.length === 1 ? '' : 's'}: ${bad.map(String).join(', ')}.`)
    next.events = Array.from(new Set(patch.events as DigestEventKey[]))
  }
  if (patch.channels !== undefined) {
    if (!Array.isArray(patch.channels)) throw new DigestSettingsError('channels must be a list: email, slack.')
    const bad = patch.channels.filter(c => !(DIGEST_CHANNELS as unknown[]).includes(c))
    if (bad.length) throw new DigestSettingsError(`Unknown channel${bad.length === 1 ? '' : 's'}: ${bad.map(String).join(', ')}. Use email and/or slack.`)
    next.channels = Array.from(new Set(patch.channels as DigestChannel[]))
  }
  if (patch.weekday !== undefined) {
    const d = Number(patch.weekday)
    if (!Number.isInteger(d) || d < 0 || d > 6) throw new DigestSettingsError('weekday must be 0 (Sunday) to 6 (Saturday).')
    next.weekday = d
  }
  if (next.enabled && next.channels.length === 0) throw new DigestSettingsError('Pick at least one way to get it: email or slack.')
  if (next.enabled && next.events.length === 0) throw new DigestSettingsError('Pick at least one event for it to cover.')
  return next
}

export async function loadDigestSettings(admin: SupabaseClient, fundId: string, userId: string): Promise<Record<DigestPeriod, DigestSetting>> {
  const { data, error } = await (admin as any).from('member_digests')
    .select('period, enabled, events, channels, weekday, last_sent_on')
    .eq('fund_id', fundId).eq('user_id', userId)
  if (error) throw new Error(`Digest settings could not be read: ${error.message}`)
  const rows = (data as any[]) ?? []
  return {
    daily: settingFromRow('daily', rows.find(r => r.period === 'daily')),
    weekly: settingFromRow('weekly', rows.find(r => r.period === 'weekly')),
  }
}

export async function saveDigestSetting(
  admin: SupabaseClient,
  fundId: string,
  userId: string,
  period: DigestPeriod,
  patch: DigestSettingPatch,
): Promise<DigestSetting> {
  const all = await loadDigestSettings(admin, fundId, userId)
  const next = applyPatch(all[period], patch)
  const { error } = await (admin as any).from('member_digests').upsert({
    fund_id: fundId, user_id: userId, period,
    enabled: next.enabled, events: next.events, channels: next.channels, weekday: next.weekday,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'fund_id,user_id,period' })
  if (error) throw new Error(`Digest settings could not be saved: ${error.message}`)
  return next
}

/** Whether a setting is due to go out on this day (UTC). */
export function dueOn(setting: Pick<DigestSetting, 'period' | 'enabled' | 'weekday' | 'lastSentOn'>, now: Date): boolean {
  if (!setting.enabled) return false
  const today = now.toISOString().slice(0, 10)
  if (setting.lastSentOn && setting.lastSentOn >= today) return false
  return setting.period === 'daily' || now.getUTCDay() === setting.weekday
}
