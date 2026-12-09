// Stablecoin allocations (crypto_stablecoin_allocations): the part of an entity's stablecoins held
// for something other than its own use. The balance sheet splits its stablecoin line into own use
// and allocated on its date (presentation.ts splitStablecoinRows). Nothing here posts an entry.
//
// Scoped like wallets: an allocation belongs to one entity, a caller sees those of the entities
// they see and changes those of the entities they may write.

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { logActivity } from '@/lib/activity'
import { db, isDate, sees, writes, type WalletActor } from './service'
import { allocationFromRow, allocationsOpenOn, type AllocationRow } from './presentation'

type Admin = SupabaseClient

const SELECT = 'id, portfolio_group, amount, purpose, for_company_id, allocated_on, released_on, notes, companies:for_company_id(name)'

export async function listAllocations(admin: Admin, actor: WalletActor, opts: { vehicle?: unknown; as_of?: unknown } = {}): Promise<Outcome<{ allocations: AllocationRow[]; asOf: string | null; totalOpen: number | null }>> {
  if (opts.as_of !== undefined && !isDate(opts.as_of)) return fail(400, 'as_of must be a date written YYYY-MM-DD.')
  let q = db(admin).from('crypto_stablecoin_allocations').select(SELECT).eq('fund_id', actor.fundId).order('allocated_on', { ascending: true }).limit(5000)
  if (typeof opts.vehicle === 'string' && opts.vehicle) q = q.eq('portfolio_group', opts.vehicle)
  const { data, error } = await q
  if (error) return dbFail(error, 'crypto-allocations-list')
  let rows = ((data as any[]) ?? []).map(allocationFromRow).filter(r => sees(actor, r.portfolio_group))
  const asOf = typeof opts.as_of === 'string' ? opts.as_of : null
  if (asOf) rows = allocationsOpenOn(rows, asOf)
  const totalOpen = asOf ? Math.round(rows.reduce((a, b) => a + b.amount, 0) * 100) / 100 : null
  return done({ allocations: rows, asOf, totalOpen })
}

export interface SaveAllocationInput {
  id?: unknown
  vehicle?: unknown
  amount?: unknown
  purpose?: unknown
  for_company_id?: unknown
  allocated_on?: unknown
  released_on?: unknown
  notes?: unknown
  remove?: unknown
}

export async function saveAllocation(admin: Admin, actor: WalletActor, input: SaveAllocationInput): Promise<Outcome<{ id: string | null; allocation: AllocationRow | null }>> {
  let existing: any = null
  if (input.id !== undefined) {
    if (typeof input.id !== 'string' || !input.id) return fail(400, 'id must be an allocation id.')
    const { data, error } = await db(admin).from('crypto_stablecoin_allocations').select('*').eq('fund_id', actor.fundId).eq('id', input.id).maybeSingle()
    if (error) return dbFail(error, 'crypto-allocation-read')
    if (!data || !sees(actor, data.portfolio_group)) return fail(404, 'Allocation not found.')
    if (!writes(actor, data.portfolio_group)) return fail(403, `You cannot change ${data.portfolio_group}'s allocations.`)
    existing = data
  }

  if (input.remove === true) {
    if (!existing) return fail(400, 'id is required to remove an allocation.')
    const { error } = await db(admin).from('crypto_stablecoin_allocations').delete().eq('fund_id', actor.fundId).eq('id', existing.id)
    if (error) return dbFail(error, 'crypto-allocation-delete')
    if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_allocation.delete', { allocationId: existing.id, via: actor.via })
    return done({ id: null, allocation: null })
  }

  const row: Record<string, unknown> = {}
  if (input.vehicle !== undefined) {
    const { data: vs, error } = await db(admin).from('fund_vehicles').select('name, aliases').eq('fund_id', actor.fundId)
    if (error) return dbFail(error, 'crypto-allocation-vehicles')
    const match = ((vs as any[]) ?? []).find(v => v.name === input.vehicle || ((v.aliases as string[] | null) ?? []).includes(String(input.vehicle)))
    if (!match) return fail(400, `No entity named "${input.vehicle}" in this fund.`)
    if (!writes(actor, match.name)) return fail(403, `You cannot change ${match.name}'s allocations.`)
    row.portfolio_group = match.name
  }
  if (input.amount !== undefined) {
    const n = Number(input.amount)
    if (!Number.isFinite(n) || n <= 0) return fail(400, 'amount must be a positive number of dollars, at face.')
    row.amount = Math.round(n * 100) / 100
  }
  if (input.purpose !== undefined) {
    const p = typeof input.purpose === 'string' ? input.purpose.trim() : ''
    if (!p || p.length > 200) return fail(400, 'purpose must be 1 to 200 characters: what the stablecoins are held for.')
    row.purpose = p
  }
  if (input.for_company_id !== undefined) {
    if (input.for_company_id === null || input.for_company_id === '') row.for_company_id = null
    else {
      if (typeof input.for_company_id !== 'string') return fail(400, 'for_company_id must be a holding id.')
      const { data: c, error } = await db(admin).from('companies').select('id').eq('fund_id', actor.fundId).eq('id', input.for_company_id).maybeSingle()
      if (error) return dbFail(error, 'crypto-allocation-company')
      if (!c) return fail(400, 'for_company_id is not a holding in this fund.')
      row.for_company_id = c.id
    }
  }
  if (input.allocated_on !== undefined) {
    if (!isDate(input.allocated_on)) return fail(400, 'allocated_on must be a date written YYYY-MM-DD.')
    row.allocated_on = input.allocated_on
  }
  if (input.released_on !== undefined) {
    if (input.released_on !== null && input.released_on !== '' && !isDate(input.released_on)) return fail(400, 'released_on must be a date written YYYY-MM-DD, or null to reopen.')
    row.released_on = input.released_on || null
  }
  if (input.notes !== undefined) {
    const t = typeof input.notes === 'string' ? input.notes.trim() : ''
    if (t.length > 2000) return fail(400, 'notes must be at most 2000 characters.')
    row.notes = t || null
  }

  const from = (row.allocated_on as string | undefined) ?? existing?.allocated_on
  const to = row.released_on !== undefined ? (row.released_on as string | null) : existing?.released_on ?? null
  if (from && to && to < from) return fail(400, 'released_on cannot be before allocated_on.')

  if (existing) {
    if (Object.keys(row).length === 0) return fail(400, 'Nothing to change.')
    row.updated_at = new Date().toISOString()
    const { data, error } = await db(admin).from('crypto_stablecoin_allocations').update(row).eq('fund_id', actor.fundId).eq('id', existing.id).select(SELECT).single()
    if (error) return dbFail(error, 'crypto-allocation-update')
    if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_allocation.update', { allocationId: existing.id, fields: Object.keys(row), via: actor.via })
    return done({ id: data.id, allocation: allocationFromRow(data) })
  }

  if (!row.portfolio_group) return fail(400, 'vehicle is required: the entity whose stablecoins these are.')
  if (row.amount === undefined) return fail(400, 'amount is required.')
  if (!row.purpose) return fail(400, 'purpose is required: what the stablecoins are held for.')
  if (!row.allocated_on) return fail(400, 'allocated_on is required: the date the stablecoins were set aside or received.')
  const { data, error } = await db(admin).from('crypto_stablecoin_allocations')
    .insert({ fund_id: actor.fundId, created_by: actor.userId, ...row }).select(SELECT).single()
  if (error) return dbFail(error, 'crypto-allocation-insert')
  if (actor.userId) logActivity(admin, actor.fundId, actor.userId, 'crypto_allocation.create', { allocationId: data.id, via: actor.via })
  return done({ id: data.id, allocation: allocationFromRow(data) })
}
