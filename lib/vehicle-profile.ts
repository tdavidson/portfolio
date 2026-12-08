// An entity's reporting profile: its strategy, who administers its books, when its LP reporting
// is due after a quarter-end, and its mailing address. Facts about the entity, kept on fund_vehicles
// (20261013165000_vehicle_reporting_profile.sql, 20261208140000_vehicle_mailing_address.sql), so a
// quarter-end question never has to be told them again. Read and written by /api/vehicles (the Edit vehicle modal) and the entity_profile /
// set_entity_profile agent tools; parsing is here so the two accept exactly the same input.

import type { SupabaseClient } from '@supabase/supabase-js'

export const STRATEGIES = ['venture', 'growth', 'buyout', 'credit', 'fund_of_funds', 'real_assets', 'other'] as const
export type Strategy = (typeof STRATEGIES)[number]

export const STRATEGY_LABELS: Record<Strategy, string> = {
  venture: 'Venture',
  growth: 'Growth equity',
  buyout: 'Buyout / private equity',
  credit: 'Private credit',
  fund_of_funds: 'Fund of funds',
  real_assets: 'Real assets',
  other: 'Other',
}

/**
 * An entity's mailing address, printed in the From and Bill-to blocks of its documents. The
 * postal code is text so leading zeros survive; country is ISO 3166-1 alpha-2.
 */
export interface MailingAddress {
  address_line1: string
  address_line2: string | null
  city: string | null
  region: string | null
  postal_code: string | null
  country: string
}

export interface VehicleProfile {
  strategy: Strategy | null
  /** An outside administrator's name, or "In-house". */
  administrator: string | null
  lpReportDaysQuarterly: number | null
  lpReportDaysAnnual: number | null
  /** Null when none is set (or before its migration is pushed). */
  address: MailingAddress | null
}

export const EMPTY_PROFILE: VehicleProfile = { strategy: null, administrator: null, lpReportDaysQuarterly: null, lpReportDaysAnnual: null, address: null }

/** The address columns, as fund_vehicles names them, beside the MailingAddress field each holds. */
export const ADDRESS_FIELDS = [
  ['address_line1', 'address_line1', 200],
  ['address_line2', 'address_line2', 200],
  ['city', 'address_city', 100],
  ['region', 'address_region', 100],
  ['postal_code', 'address_postal_code', 20],
  ['country', 'address_country', 2],
] as const

export const ADDRESS_COLUMNS = ADDRESS_FIELDS.map(([, col]) => col).join(', ')

/** The columns before the address migration (20261013165000). */
export const BASE_PROFILE_COLUMNS = 'strategy, administrator, lp_report_days_quarterly, lp_report_days_annual'

/** The columns, as fund_vehicles names them. */
export const PROFILE_COLUMNS = `${BASE_PROFILE_COLUMNS}, ${ADDRESS_COLUMNS}`

export const DEFAULT_COUNTRY = 'US'

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** The address a fund_vehicles row holds, or null when it has none. */
export function addressFromRow(row: Record<string, unknown> | null | undefined): MailingAddress | null {
  const line1 = str(row?.address_line1)
  if (!row || !line1) return null
  return {
    address_line1: line1,
    address_line2: str(row.address_line2),
    city: str(row.address_city),
    region: str(row.address_region),
    postal_code: str(row.address_postal_code),
    country: str(row.address_country)?.toUpperCase() ?? DEFAULT_COUNTRY,
  }
}

/**
 * The address as a document prints it: street lines, then "City, Region Postal", then the country
 * when it is not the US. One line per row, joined with newlines.
 */
export function formatAddress(a: MailingAddress | null | undefined): string | null {
  if (!a) return null
  const locality = [[a.city, a.region].filter(Boolean).join(', '), a.postal_code].filter(Boolean).join(' ')
  const lines = [a.address_line1, a.address_line2, locality || null, a.country && a.country !== DEFAULT_COUNTRY ? a.country : null]
  return lines.filter((l): l is string => !!l).join('\n')
}

/**
 * The column update for an address sent as a whole: the object replaces every field (a field left
 * out is cleared, country defaults to US), and null clears the address. Also writes the
 * letterhead_address text, so every document that prints the entity's letterhead reads the same
 * address (lib/vehicle-letterhead.ts).
 */
export function parseAddress(v: unknown): { update: Record<string, unknown> } | { error: string } {
  const update: Record<string, unknown> = {}
  if (v === null || v === '') {
    for (const [, col] of ADDRESS_FIELDS) update[col] = null
    update.letterhead_address = null
    return { update }
  }
  if (typeof v !== 'object' || Array.isArray(v)) return { error: 'address must be an object (address_line1, address_line2, city, region, postal_code, country), or null to clear it' }
  const body = v as Record<string, unknown>
  const camel: Record<string, string> = { address_line1: 'addressLine1', address_line2: 'addressLine2', postal_code: 'postalCode' }
  const known = new Set<string>(ADDRESS_FIELDS.flatMap(([f]) => [f, camel[f] ?? f]))
  const unknown = Object.keys(body).filter(k => !known.has(k))
  if (unknown.length) return { error: `address has unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}` }
  const out: Record<string, string | null> = {}
  for (const [field, col, max] of ADDRESS_FIELDS) {
    const raw = field in body ? body[field] : body[camel[field] ?? field]
    if (raw != null && typeof raw !== 'string') return { error: `address.${field} must be text` }
    const val = str(raw)
    if (val && val.length > max) return { error: `address.${field} must be at most ${max} characters` }
    out[field] = val
    update[col] = val
  }
  if (!out.address_line1) {
    // Every field blank is the same as null.
    if (Object.values(out).every(x => !x)) return parseAddress(null)
    return { error: 'address.address_line1 is required when any address field is set' }
  }
  const country = (out.country ?? DEFAULT_COUNTRY).toUpperCase()
  if (!/^[A-Z]{2}$/.test(country)) return { error: 'address.country must be a two-letter ISO 3166-1 code, e.g. US' }
  update.address_country = country
  update.letterhead_address = formatAddress(addressFromRow(update))
  return { update }
}

export function profileFromRow(row: Record<string, unknown> | null | undefined): VehicleProfile {
  if (!row) return EMPTY_PROFILE
  const n = (v: unknown) => (typeof v === 'number' ? v : null)
  return {
    strategy: STRATEGIES.includes(row.strategy as Strategy) ? (row.strategy as Strategy) : null,
    administrator: typeof row.administrator === 'string' && row.administrator.trim() ? row.administrator : null,
    lpReportDaysQuarterly: n(row.lp_report_days_quarterly),
    lpReportDaysAnnual: n(row.lp_report_days_annual),
    address: addressFromRow(row),
  }
}

/**
 * A partial profile from a request body (camelCase or snake_case keys), as the column update to
 * write. Absent keys are left alone; null or '' clears. `address` is replaced whole (parseAddress).
 * Returns an error message for bad input.
 */
export function parseProfilePatch(body: Record<string, unknown>): { update: Record<string, unknown> } | { error: string } {
  const pick = (camel: string, snake: string) => (camel in body ? body[camel] : body[snake])
  const has = (camel: string, snake: string) => camel in body || snake in body
  const update: Record<string, unknown> = {}

  if (has('strategy', 'strategy')) {
    const v = body.strategy
    if (v === null || v === '') update.strategy = null
    else if (typeof v === 'string' && STRATEGIES.includes(v as Strategy)) update.strategy = v
    else return { error: `strategy must be one of ${STRATEGIES.join(', ')}` }
  }
  if (has('administrator', 'administrator')) {
    const v = body.administrator
    if (v === null || v === '') update.administrator = null
    else if (typeof v === 'string' && v.trim().length <= 200) update.administrator = v.trim() || null
    else return { error: 'administrator must be a name of at most 200 characters, or "In-house"' }
  }
  for (const [camel, snake, label] of [
    ['lpReportDaysQuarterly', 'lp_report_days_quarterly', 'Quarterly LP reporting days'],
    ['lpReportDaysAnnual', 'lp_report_days_annual', 'Annual LP reporting days'],
  ] as const) {
    if (!has(camel, snake)) continue
    const v = pick(camel, snake)
    if (v === null || v === '') { update[snake] = null; continue }
    const d = Number(v)
    if (!Number.isInteger(d) || d < 1 || d > 365) return { error: `${label} must be a whole number of days, 1 to 365` }
    update[snake] = d
  }
  if ('address' in body) {
    const parsed = parseAddress(body.address)
    if ('error' in parsed) return parsed
    Object.assign(update, parsed.update)
  }
  return { update }
}

/**
 * When LP reporting for a quarter-end is due, from the profile: the annual window for a December
 * quarter-end, the quarterly one otherwise. Null when the profile does not say.
 */
export function lpReportingDueDate(profile: VehicleProfile, quarterEnd: string): string | null {
  const annual = quarterEnd.slice(5) === '12-31'
  const days = annual ? profile.lpReportDaysAnnual ?? null : profile.lpReportDaysQuarterly ?? null
  if (days == null) return null
  const d = new Date(`${quarterEnd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * Profiles for the given entities, by id. Before the migration is pushed the columns do not exist:
 * every profile reads as not set rather than failing the caller.
 */
export async function loadVehicleProfiles(admin: SupabaseClient, fundId: string, ids: string[]): Promise<Map<string, VehicleProfile>> {
  const out = new Map<string, VehicleProfile>()
  if (ids.length === 0) return out
  let res = await (admin as any).from('fund_vehicles').select(`id, ${PROFILE_COLUMNS}`).eq('fund_id', fundId).in('id', ids)
  // The address columns not migrated yet (20261208140000): the rest of the profile still reads.
  if (res.error && /column|schema cache/i.test(res.error.message ?? '')) {
    res = await (admin as any).from('fund_vehicles').select(`id, ${BASE_PROFILE_COLUMNS}`).eq('fund_id', fundId).in('id', ids)
  }
  const { data, error } = res
  if (error) {
    if (/column|schema cache/i.test(error.message ?? '')) return out
    throw new Error(`Entity profiles could not be read: ${error.message}`)
  }
  for (const row of (data ?? []) as Record<string, unknown>[]) out.set(String(row.id), profileFromRow(row))
  return out
}

const MISSING_COLUMN = /column|schema cache/i

/**
 * One entity's profile row. `addressAvailable` is false before the address migration is pushed,
 * when the rest still reads; `available` is false before the profile migration itself.
 */
export async function loadProfileRow(admin: SupabaseClient, fundId: string, vehicleId: string): Promise<
  { row: Record<string, unknown> | null; available: boolean; addressAvailable: boolean } | { error: string }
> {
  const read = (cols: string) => (admin as any).from('fund_vehicles').select(cols).eq('fund_id', fundId).eq('id', vehicleId).maybeSingle()
  let res = await read(PROFILE_COLUMNS)
  if (!res.error) return { row: res.data ?? null, available: true, addressAvailable: true }
  if (!MISSING_COLUMN.test(res.error.message ?? '')) return { error: res.error.message }
  res = await read(BASE_PROFILE_COLUMNS)
  if (!res.error) return { row: res.data ?? null, available: true, addressAvailable: false }
  if (!MISSING_COLUMN.test(res.error.message ?? '')) return { error: res.error.message }
  return { row: null, available: false, addressAvailable: false }
}
