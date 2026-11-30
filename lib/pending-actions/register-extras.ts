// The extras a capital call or a distribution can carry beyond its lines, as the Capital calls and
// Capital accounts pages send them: charges collected with a call, deductions taken from a
// distribution, and payments already made (an imported register). Shared by the issue_capital_call
// and declare_distribution actions; resolves partner names and account codes within the vehicle.

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadEntityNames } from '@/lib/accounting/load'
import { accountIdByCode } from '@/lib/accounting/persist'
import type { CallCharge } from '@/lib/accounting/call-extras'
import type { RegisterPayment } from '@/lib/accounting/register-sheet'

export interface ChargeRef { lp: string; amount: number; accountCode: string; description?: string | null }
export interface PaymentRef { lp: string; amount: number; date?: string | null }

const ISO = /^\d{4}-\d{2}-\d{2}$/

export interface PartnerResolver { idOf(ref: string): string; nameOf(id: string): string }

export async function partnerResolver(admin: SupabaseClient, fundId: string, group: string): Promise<PartnerResolver> {
  const names = await loadEntityNames(admin, fundId, group)
  const entries = Array.from(names.entries())
  return {
    idOf(raw: string) {
      const ref = String(raw ?? '').trim()
      if (!ref) throw new Error('Each line names an LP.')
      const lower = ref.toLowerCase()
      let hits = entries.filter(([id, name]) => id === ref || name.toLowerCase() === lower)
      if (hits.length === 0) hits = entries.filter(([, name]) => name.toLowerCase().includes(lower))
      if (hits.length === 0) throw new Error(`No partner of ${group} matching "${ref}".`)
      if (hits.length > 1) throw new Error(`"${ref}" matches ${hits.length} partners of ${group} (${hits.map(h => h[1]).join(', ')}). Pass one.`)
      return hits[0][0]
    },
    nameOf: (id: string) => names.get(id) ?? id,
  }
}

/** Charges or deductions, each to an account on this vehicle's chart (by code). */
export async function resolveCharges(admin: SupabaseClient, fundId: string, group: string, partners: PartnerResolver, raw: unknown, label: string): Promise<CallCharge[]> {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const codes = await accountIdByCode(admin, fundId, group)
  return (raw as ChargeRef[]).map(c => {
    const amount = Number(c?.amount)
    if (!Number.isFinite(amount) || amount <= 0) throw new Error(`Each ${label} needs an amount above zero.`)
    const accountId = codes.get(String(c?.accountCode ?? ''))
    if (!accountId) throw new Error(`Unknown account code ${c?.accountCode} for ${group}.`)
    return { lpEntityId: partners.idOf(c?.lp), amount: Math.round(amount * 100) / 100, accountId, description: String(c?.description ?? '').slice(0, 200) || label }
  })
}

/** Payments already made against the register's lines. */
export function resolvePayments(partners: PartnerResolver, raw: unknown): RegisterPayment[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  return (raw as PaymentRef[]).map(p => {
    const amount = Number(p?.amount)
    if (!Number.isFinite(amount) || amount <= 0) throw new Error('Each payment needs an amount above zero.')
    if (p?.date && !ISO.test(String(p.date))) throw new Error('A payment date must be YYYY-MM-DD.')
    return { lpEntityId: partners.idOf(p?.lp), amount: Math.round(amount * 100) / 100, date: p?.date ? String(p.date) : null }
  })
}

/** Lines as the extras take them: partner → amount. */
export function linesMap(lines: { lpEntityId: string; amount: number }[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const l of lines) out.set(l.lpEntityId, (out.get(l.lpEntityId) ?? 0) + (Number(l.amount) || 0))
  return out
}

/** For a preview: who, how much, and against what. */
export function describeCharges(charges: CallCharge[], partners: PartnerResolver) {
  return charges.map(c => ({ partner: partners.nameOf(c.lpEntityId), amount: c.amount, description: c.description }))
}
export function describePayments(payments: RegisterPayment[], partners: PartnerResolver) {
  return payments.map(p => ({ partner: partners.nameOf(p.lpEntityId), amount: p.amount, date: p.date ?? null }))
}
