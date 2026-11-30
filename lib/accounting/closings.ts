// A vehicle's closings and who was admitted at each. Shared by api/accounting/closings and the
// closing tools (lib/agent/closing-tools.ts), so both doors read and write the same way. The caller
// has already resolved the vehicle and checked the grant.

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadEntityNames } from '@/lib/accounting/load'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'

const isoDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
const DUPLICATE = 'A closing with that name already exists for this vehicle'

/** Closings oldest first, each with its members, and the partners admitted at none. */
export async function listClosings(admin: SupabaseClient, fundId: string, group: string, vehicleId: string | null): Promise<Outcome<{ closings: any[]; unassigned: any[] }>> {
  if (!vehicleId) return done({ closings: [], unassigned: [] })
  const a = admin as any
  const [{ data: closings, error }, names, { data: invs }] = await Promise.all([
    a.from('vehicle_closings').select('id, name, close_date, notes, vehicle_closing_members(lp_entity_id)')
      .eq('fund_id', fundId).eq('vehicle_id', vehicleId).order('close_date', { ascending: true }),
    loadEntityNames(admin, fundId, group),
    a.from('lp_investments').select('entity_id').eq('fund_id', fundId).eq('portfolio_group', group),
  ])
  if (error) return dbFail(error, 'accounting-closings')

  const admitted = new Set<string>()
  const out = ((closings ?? []) as any[]).map(c => {
    const members = ((c.vehicle_closing_members ?? []) as any[]).map(m => m.lp_entity_id as string)
    for (const m of members) admitted.add(m)
    return {
      id: c.id, name: c.name, closeDate: c.close_date, notes: c.notes ?? null,
      members: members.map(id => ({ lpEntityId: id, name: names.get(id) ?? id })).sort((x, y) => x.name.localeCompare(y.name)),
    }
  })
  const partnerIds = Array.from(new Set(((invs ?? []) as any[]).map(r => r.entity_id as string)))
  const unassigned = partnerIds.filter(id => !admitted.has(id)).map(id => ({ lpEntityId: id, name: names.get(id) ?? id })).sort((x, y) => x.name.localeCompare(y.name))
  return done({ closings: out, unassigned })
}

/** Body: { name, closeDate, notes? } */
export async function createClosing(admin: SupabaseClient, fundId: string, vehicleId: string, body: any): Promise<Outcome<{ ok: true; id: string }>> {
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : ''
  if (!name) return fail(400, 'A name is required')
  if (!isoDate(body?.closeDate)) return fail(400, 'closeDate must be YYYY-MM-DD')
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 2000) || null : null
  const { data, error } = await (admin as any)
    .from('vehicle_closings')
    .insert({ fund_id: fundId, vehicle_id: vehicleId, name, close_date: body.closeDate, notes })
    .select('id').single()
  if (error) {
    if (error.code === '23505') return fail(409, DUPLICATE)
    return dbFail(error, 'accounting-closings')
  }
  return done({ ok: true as const, id: data.id as string })
}

/**
 * Body: { id, name?, closeDate?, notes?, members?: lpEntityId[] }. `members` replaces the admitted
 * set; an entity is admitted at one close per vehicle, so adding it here removes it from another.
 */
export async function updateClosing(admin: SupabaseClient, fundId: string, vehicleId: string, body: any): Promise<Outcome<{ ok: true }>> {
  const a = admin as any
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) return fail(400, 'id is required')
  const { data: closing } = await a.from('vehicle_closings').select('id').eq('id', id).eq('fund_id', fundId).eq('vehicle_id', vehicleId).maybeSingle()
  if (!closing) return fail(404, 'Not found')

  const update: Record<string, unknown> = {}
  if (body?.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : ''
    if (!name) return fail(400, 'A name is required')
    update.name = name
  }
  if (body?.closeDate !== undefined) {
    if (!isoDate(body.closeDate)) return fail(400, 'closeDate must be YYYY-MM-DD')
    update.close_date = body.closeDate
  }
  if (body?.notes !== undefined) update.notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) || null : null
  if (Object.keys(update).length > 0) {
    update.updated_at = new Date().toISOString()
    const { error } = await a.from('vehicle_closings').update(update).eq('id', id).eq('fund_id', fundId)
    if (error) {
      if (error.code === '23505') return fail(409, DUPLICATE)
      return dbFail(error, 'accounting-closings')
    }
  }

  if (Array.isArray(body?.members)) {
    const wanted: string[] = Array.from(new Set(body.members.filter((x: unknown): x is string => typeof x === 'string')))
    // Members must be this fund's entities — never trust the body's scope.
    const { data: ents } = wanted.length ? await a.from('lp_entities').select('id').eq('fund_id', fundId).in('id', wanted) : { data: [] }
    const valid = new Set(((ents ?? []) as any[]).map(e => e.id as string))
    if (valid.size !== wanted.length) return fail(400, 'One or more partners are not in this fund')

    // One admission per vehicle: drop these entities from the vehicle's other closings first.
    const { data: siblings } = await a.from('vehicle_closings').select('id').eq('fund_id', fundId).eq('vehicle_id', vehicleId).neq('id', id)
    const siblingIds = ((siblings ?? []) as any[]).map(s => s.id as string)
    if (siblingIds.length && wanted.length) {
      await a.from('vehicle_closing_members').delete().in('closing_id', siblingIds).in('lp_entity_id', wanted)
    }
    const { error: delErr } = await a.from('vehicle_closing_members').delete().eq('closing_id', id)
    if (delErr) return dbFail(delErr, 'accounting-closings')
    if (wanted.length) {
      const { error: insErr } = await a.from('vehicle_closing_members').insert(wanted.map(lp_entity_id => ({ fund_id: fundId, closing_id: id, lp_entity_id })))
      if (insErr) return dbFail(insErr, 'accounting-closings')
    }
  }
  return done({ ok: true as const })
}

/** The closing and its memberships. Commitments are untouched. */
export async function deleteClosing(admin: SupabaseClient, fundId: string, vehicleId: string, id: string): Promise<Outcome<{ ok: true }>> {
  if (!id) return fail(400, 'id is required')
  const { data, error } = await (admin as any).from('vehicle_closings').delete().eq('id', id).eq('fund_id', fundId).eq('vehicle_id', vehicleId).select('id')
  if (error) return dbFail(error, 'accounting-closings')
  if (!data?.length) return fail(404, 'Not found')
  return done({ ok: true as const })
}
