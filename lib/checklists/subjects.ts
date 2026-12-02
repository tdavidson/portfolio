// What a checklist sits on: one record (a capital call, a distribution, an LP letter) or a vehicle's
// period (a close, a quarter's LP statements). Resolving it checks it exists in this fund and that
// the caller can see its vehicle, and gives the checklist its title and the automatic checks their
// inputs.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { AccessContext } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { RECORD_TYPE_META, type RecordType } from './types'

export interface Subject {
  recordType: RecordType
  /** The record's id, for a record subject. */
  subjectId: string | null
  vehicleId: string | null
  /** The vehicle's name, which the ledger tables key on (portfolio_group). */
  vehicle: string | null
  /** The period end, for a period subject, or the period a letter covers. */
  periodEnd: string | null
  /** subject_key: the record id, or vehicle id and period end. */
  key: string
  title: string
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** The quarter's last day. Pure. */
export function quarterEnd(year: number, quarter: number): string {
  const month = quarter * 3
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`
}

/** The subject key for a period subject. Pure. */
export function periodKey(vehicleId: string, periodEnd: string): string {
  return `${vehicleId}:${periodEnd}`
}

async function vehicles(admin: SupabaseClient, fundId: string): Promise<{ id: string; name: string; aliases: string[] }[]> {
  const { data } = await (admin as any).from('fund_vehicles').select('id, name, aliases').eq('fund_id', fundId)
  return ((data ?? []) as any[]).map(v => ({ id: v.id, name: v.name, aliases: v.aliases ?? [] }))
}

/** A vehicle named by id, name or alias (case-insensitive). */
function findVehicle(list: { id: string; name: string; aliases: string[] }[], raw: string) {
  const want = raw.trim().toLowerCase()
  return list.find(v => v.id === raw.trim())
    ?? list.find(v => v.name.toLowerCase() === want)
    ?? list.find(v => v.aliases.some(a => a.toLowerCase() === want))
    ?? null
}

/**
 * Resolve the record a checklist goes on. `input` carries `subject_id` for a record type, or
 * `vehicle` and `period_end` for a period type. With `access`, the vehicle must be in the caller's
 * scope; the automatic checks pass none, since they re-resolve a subject the caller already saw.
 */
export async function resolveSubject(
  admin: SupabaseClient,
  fundId: string,
  recordType: RecordType,
  input: { subject_id?: unknown; vehicle?: unknown; period_end?: unknown },
  access?: AccessContext,
): Promise<Outcome<Subject>> {
  const meta = RECORD_TYPE_META[recordType]
  const list = await vehicles(admin, fundId)
  const nameOf = (id: string | null) => (id ? list.find(v => v.id === id)?.name ?? null : null)
  const inScope = (id: string | null) => !access || canSeeVehicle(access, id)

  if (meta.subject === 'period') {
    const rawVehicle = typeof input.vehicle === 'string' ? input.vehicle : ''
    const periodEnd = typeof input.period_end === 'string' ? input.period_end.trim() : ''
    if (!ISO_DATE.test(periodEnd)) return fail(400, 'Give the period end as YYYY-MM-DD.')
    let v = rawVehicle ? findVehicle(list, rawVehicle) : null
    if (!rawVehicle) {
      const mine = list.filter(x => inScope(x.id))
      if (mine.length === 1) v = mine[0]
      else return fail(400, 'Name the vehicle.')
    }
    if (!v || !inScope(v.id)) return fail(404, `No vehicle "${rawVehicle}" in your scope.`)
    const title = `${meta.label}: ${v.name}, ${periodEnd}`
    return done({ recordType, subjectId: null, vehicleId: v.id, vehicle: v.name, periodEnd, key: periodKey(v.id, periodEnd), title })
  }

  const id = typeof input.subject_id === 'string' ? input.subject_id.trim() : ''
  if (!UUID.test(id)) return fail(400, `Give subject_id: ${meta.subjectHint}`)

  if (recordType === 'capital_call') {
    const { data, error } = await (admin as any).from('capital_calls')
      .select('id, vehicle_id, call_date, call_number, description').eq('fund_id', fundId).eq('id', id).maybeSingle()
    if (error) return dbFail(error, 'checklists.subject.call')
    if (!data || !inScope(data.vehicle_id)) return fail(404, 'No capital call with that id that you can see.')
    const name = nameOf(data.vehicle_id)
    const label = data.call_number ? `call ${data.call_number}` : (data.description || 'call')
    return done({
      recordType, subjectId: id, vehicleId: data.vehicle_id ?? null, vehicle: name, periodEnd: null, key: id,
      title: `Capital call: ${name ? `${name}, ` : ''}${label}, ${data.call_date}`,
    })
  }

  if (recordType === 'distribution') {
    const { data, error } = await (admin as any).from('distributions')
      .select('id, vehicle_id, distribution_date, distribution_number, description').eq('fund_id', fundId).eq('id', id).maybeSingle()
    if (error) return dbFail(error, 'checklists.subject.distribution')
    if (!data || !inScope(data.vehicle_id)) return fail(404, 'No distribution with that id that you can see.')
    const name = nameOf(data.vehicle_id)
    const label = data.distribution_number ? `distribution ${data.distribution_number}` : (data.description || 'distribution')
    return done({
      recordType, subjectId: id, vehicleId: data.vehicle_id ?? null, vehicle: name, periodEnd: null, key: id,
      title: `Distribution: ${name ? `${name}, ` : ''}${label}, ${data.distribution_date}`,
    })
  }

  // lp_letter
  const { data, error } = await (admin as any).from('lp_letters')
    .select('*').eq('fund_id', fundId).eq('id', id).maybeSingle()
  if (error) return dbFail(error, 'checklists.subject.letter')
  const vehicleId: string | null = data?.vehicle_id ?? (data?.portfolio_group ? findVehicle(list, data.portfolio_group)?.id ?? null : null)
  if (!data || !inScope(vehicleId)) return fail(404, 'No LP letter with that id that you can see.')
  const periodEnd = data.is_year_end ? `${data.period_year}-12-31` : quarterEnd(Number(data.period_year), Number(data.period_quarter))
  return done({
    recordType, subjectId: id, vehicleId, vehicle: nameOf(vehicleId) ?? data.portfolio_group ?? null, periodEnd, key: id,
    title: `LP letter: ${data.portfolio_group ? `${data.portfolio_group}, ` : ''}${data.period_label}`,
  })
}

export interface SubjectCandidate {
  /** subject_id for a record type, the vehicle's id for a period type. */
  id: string
  label: string
}

/**
 * What a checklist of this type could go on, for the app's start form: the vehicles in scope for a
 * period type, or the latest records for a record type. The caller has already checked read on the
 * record type.
 */
export async function listSubjectCandidates(admin: SupabaseClient, access: AccessContext, recordType: RecordType): Promise<SubjectCandidate[]> {
  const list = (await vehicles(admin, access.fundId)).filter(v => canSeeVehicle(access, v.id))
  const nameOf = (id: string | null) => (id ? list.find(v => v.id === id)?.name ?? null : null)
  const visibleRow = (vehicleId: string | null) => canSeeVehicle(access, vehicleId)
  if (RECORD_TYPE_META[recordType].subject === 'period') return list.map(v => ({ id: v.id, label: v.name })).sort((a, b) => a.label.localeCompare(b.label))

  if (recordType === 'capital_call') {
    const { data } = await (admin as any).from('capital_calls').select('id, vehicle_id, call_date, call_number, description')
      .eq('fund_id', access.fundId).order('call_date', { ascending: false }).limit(100)
    return ((data ?? []) as any[]).filter(r => visibleRow(r.vehicle_id)).slice(0, 50).map(r => ({
      id: r.id, label: [nameOf(r.vehicle_id), r.call_number ? `Call ${r.call_number}` : r.description || 'Call', r.call_date].filter(Boolean).join(' · '),
    }))
  }
  if (recordType === 'distribution') {
    const { data } = await (admin as any).from('distributions').select('id, vehicle_id, distribution_date, distribution_number, description, status')
      .eq('fund_id', access.fundId).order('distribution_date', { ascending: false }).limit(100)
    return ((data ?? []) as any[]).filter(r => visibleRow(r.vehicle_id) && r.status !== 'void').slice(0, 50).map(r => ({
      id: r.id, label: [nameOf(r.vehicle_id), r.distribution_number ? `Distribution ${r.distribution_number}` : r.description || 'Distribution', r.distribution_date].filter(Boolean).join(' · '),
    }))
  }
  const { data } = await (admin as any).from('lp_letters').select('id, vehicle_id, portfolio_group, period_label, period_year, period_quarter')
    .eq('fund_id', access.fundId).order('period_year', { ascending: false }).order('period_quarter', { ascending: false }).limit(100)
  return ((data ?? []) as any[])
    .filter(r => visibleRow(r.vehicle_id ?? list.find(v => v.name === r.portfolio_group)?.id ?? null))
    .slice(0, 50)
    .map(r => ({ id: r.id, label: [r.portfolio_group, r.period_label].filter(Boolean).join(' · ') }))
}
