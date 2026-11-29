// Load what the books expect for a distribution, compare the administrator's file with it
// (distribution-admin-check.ts), and keep the result on a declared distribution.

import type { SupabaseClient } from '@supabase/supabase-js'
import { carryFreeIds } from '@portfolio/fund-engine'
import { loadCarryTerms } from './carry'
import { listDistributions, previewDistribution } from './distributions'
import { vehicleIdByName } from './vehicle-id'
import { loadPullContext } from '@/lib/admin-reporting/store'
import {
  adminRowsFromCsv, cleanAdminRows, compareAdminDistribution,
  type AdminDistributionRow, type DistributionAdminCheck, type ExpectedDistribution,
} from './distribution-admin-check'

const ISO = /^\d{4}-\d{2}-\d{2}$/
const r2 = (n: number) => Math.round(n * 100) / 100

export interface AdminCheckRequest {
  /** The administrator's file as CSV text, or `rows`. */
  csv?: unknown
  rows?: unknown
  fileName?: unknown
  /** A declared distribution to check against. The result is saved on it. */
  distributionId?: unknown
  /** Otherwise a preview: the amount (default: the file's total), the date and the split. */
  total?: unknown
  asOf?: unknown
  method?: unknown
}

export type AdminCheckOutcome =
  | { check: DistributionAdminCheck; saved: boolean; note?: string }
  | { error: string; status: number }

export async function runDistributionAdminCheck(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  userId: string | null,
  req: AdminCheckRequest,
  today: string = new Date().toISOString().slice(0, 10),
): Promise<AdminCheckOutcome> {
  const rows: AdminDistributionRow[] | string = typeof req.csv === 'string' && req.csv.trim()
    ? adminRowsFromCsv(req.csv)
    : req.rows != null ? cleanAdminRows(req.rows) : 'Give the administrator\'s file as csv, or its rows.'
  if (typeof rows === 'string') return { error: rows, status: 400 }
  const vehicleId = await vehicleIdByName(admin, fundId, group)
  if (!vehicleId) return { error: 'Unknown vehicle', status: 400 }
  const fileName = typeof req.fileName === 'string' && req.fileName.trim() ? req.fileName.trim().slice(0, 300) : undefined

  const terms = await loadCarryTerms(admin, fundId, group)
  const carryFree = Array.from(carryFreeIds(terms))
  const termsOut = { kind: terms.kind, carryRate: terms.carryRate, prefRate: terms.prefRate }

  let expected: ExpectedDistribution
  let asOf: string
  const distributionId = typeof req.distributionId === 'string' && req.distributionId ? req.distributionId : null
  if (distributionId) {
    const d = (await listDistributions(admin, fundId, group, today)).find(x => x.distributionId === distributionId)
    if (!d) return { error: 'Distribution not found on this vehicle (a void or draft one cannot be checked).', status: 404 }
    asOf = d.date
    expected = {
      against: { kind: 'declared', distributionId, date: d.date, description: d.description },
      splitMethod: d.splitMethod,
      lines: d.lines.filter(l => l.role === 'lp').map(l => ({
        lpEntityId: l.lpEntityId, name: l.name, amount: l.amount,
        deductions: r2((l.deductions ?? []).reduce((s, x) => s + x.amount, 0)),
        breakdown: l.breakdown ?? null,
      })),
      carryLines: d.lines.filter(l => l.role === 'carry').map(l => ({ lpEntityId: l.lpEntityId, name: l.name, amount: l.amount })),
      carryFree,
      terms: termsOut,
    }
  } else {
    asOf = typeof req.asOf === 'string' && ISO.test(req.asOf) ? req.asOf : today
    const method = req.method === 'pro_rata' ? 'pro_rata' : 'waterfall'
    const fileTotal = r2(rows.reduce((s, r) => s + (r.amount ?? r.net ?? 0) + (r.carry ?? 0), 0))
    const total = Number(req.total ?? fileTotal)
    if (!Number.isFinite(total) || total <= 0) return { error: 'A positive total is needed to preview the distribution (the file adds to nothing).', status: 400 }
    const p = await previewDistribution(admin, fundId, group, r2(total), asOf, method)
    const breakdown = new Map(p.lineBreakdown.map(b => [b.lpEntityId, b]))
    expected = {
      against: { kind: 'preview', asOf, method },
      splitMethod: p.method,
      lines: p.lines.map(l => {
        const b = breakdown.get(l.lpEntityId)
        return { lpEntityId: l.lpEntityId, name: p.names[l.lpEntityId] ?? l.lpEntityId, amount: l.amount, breakdown: b ? { returnOfCapital: b.returnOfCapital, preferred: b.preferred, profit: b.profit } : null }
      }),
      carryLines: p.carryLines.map(l => ({ lpEntityId: l.lpEntityId, name: p.names[l.lpEntityId] ?? l.lpEntityId, amount: l.amount })),
      carryFree,
      terms: termsOut,
    }
  }

  const ctx = await loadPullContext(admin, fundId, vehicleId, asOf).catch(() => ({ partners: [], links: [] }))
  const check = compareAdminDistribution({ rows, expected, partners: ctx.partners, links: ctx.links, file: fileName })
  check.checkedBy = userId

  if (!distributionId) return { check, saved: false, note: 'Checked against a preview, so nothing is saved. Declare the distribution and check again to keep the result with it.' }
  const { error } = await (admin as any).from('distributions').update({ admin_check: check })
    .eq('id', distributionId).eq('fund_id', fundId).eq('vehicle_id', vehicleId)
  if (error) {
    return /admin_check/.test(error.message)
      ? { check, saved: false, note: 'Not saved: keeping the check needs migration 20261129120000_distribution_admin_check.sql.' }
      : { error: error.message, status: 500 }
  }
  return { check, saved: true }
}
