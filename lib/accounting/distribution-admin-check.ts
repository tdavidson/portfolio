// The administrator's distribution file against the books' waterfall, before anyone is paid. Pure:
// the caller loads what the books expect (a preview at a date, or a declared distribution) and the
// partner matching context, and this compares partner by partner.
//
// A difference is a question for the administrator, never a verdict on who is right. Each finding
// carries the likely causes the terms support, in the same shape statement review uses.

import { matchPartners, type LinkRef, type PartnerRef } from '@/lib/admin-reporting/figures'
import { parseCsvRows } from '@/lib/admin-reporting/csv'
import type { Cause } from '@/lib/statement-review/types'

const r2 = (n: number) => Math.round(n * 100) / 100
export const DISTRIBUTION_TOLERANCE = 0.01

/** One row of the administrator's file. Amounts are what the partner receives. */
export interface AdminDistributionRow {
  /** The administrator's id for the partner. Falls back to the name. */
  externalId: string
  name: string
  /** The app partner, when the caller already knows it. */
  lpEntityId?: string
  /** The partner's distribution before deductions, carried interest excluded. */
  amount?: number
  returnOfCapital?: number
  preferred?: number
  profit?: number
  /** Carried interest paid to this partner (the GP's carry recipients). */
  carry?: number
  /** What is wired, after deductions. Compared only when `amount` is not given. */
  net?: number
}

/** What the books say each partner gets. */
export interface ExpectedDistribution {
  against:
    | { kind: 'declared'; distributionId: string; date: string; description: string | null }
    | { kind: 'preview'; asOf: string; method: 'waterfall' | 'pro_rata' }
  splitMethod: string
  lines: {
    lpEntityId: string
    name: string
    amount: number
    /** Deductions taken from the line before it is wired (declared distributions only). */
    deductions?: number
    breakdown?: { returnOfCapital: number; preferred: number; profit: number } | null
  }[]
  carryLines: { lpEntityId: string; name: string; amount: number }[]
  /** Partners the carry terms charge no carried interest. */
  carryFree: string[]
  terms?: { kind: string; carryRate: number; prefRate: number } | null
}

export type AdminCheckField = 'amount' | 'net' | 'carry' | 'returnOfCapital' | 'preferred' | 'profit' | 'total' | 'partner'

export interface AdminCheckFinding {
  severity: 'error' | 'warning' | 'info'
  field: AdminCheckField
  partner: string | null
  lpEntityId?: string
  stated?: number
  expected?: number
  difference?: number
  message: string
  causes?: Cause[]
}

export interface DistributionAdminCheck {
  checkedAt: string
  checkedBy?: string | null
  file: string
  against: ExpectedDistribution['against']
  adminTotal: number
  expectedTotal: number
  partners: number
  counts: { error: number; warning: number; info: number }
  /** True when nothing at error or warning: the file can be paid as the books have it. */
  tiesOut: boolean
  findings: AdminCheckFinding[]
}

const FIELD_LABEL: Record<string, string> = {
  amount: 'distribution', net: 'net payment', carry: 'carried interest',
  returnOfCapital: 'return of capital', preferred: 'preferred return', profit: 'profit',
}

const money = (n: number) => {
  const s = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return n < 0 ? `(${s})` : s
}
const pct = (n: number) => `${r2(n * 100)}%`

// ── Reading the file ──────────────────────────────────────────────────────────────────────────

const COLUMNS: Record<keyof AdminDistributionRow, string[]> = {
  externalId: ['partner id', 'investor id', 'lp id', 'external id', 'account id', 'account number', 'id'],
  name: ['partner', 'partner name', 'investor', 'investor name', 'limited partner', 'lp', 'lp name', 'name'],
  lpEntityId: ['lp entity id', 'lpentityid'],
  amount: ['gross', 'gross distribution', 'gross amount', 'distribution', 'distribution amount', 'amount', 'total distribution', 'lp distribution'],
  returnOfCapital: ['return of capital', 'roc', 'capital returned', 'return of contributed capital'],
  preferred: ['preferred', 'preferred return', 'pref', 'hurdle'],
  profit: ['profit', 'gain', 'profit split', 'residual', 'profit share'],
  carry: ['carry', 'carried interest', 'carried interest paid', 'gp carry'],
  net: ['net', 'net distribution', 'net amount', 'net payment', 'wire', 'wire amount', 'net payable'],
}

const norm = (s: string) => s.toLowerCase().replace(/[()$:*]/g, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()

/** "$1,250.00", "(400)" and "-400" read as numbers; anything else is undefined. */
export function readAmount(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? r2(v) : undefined
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  if (!t || t === '-' || t === '—') return undefined
  const neg = /^\(.*\)$/.test(t) || t.startsWith('-')
  const n = Number(t.replace(/[()$,\s-]/g, ''))
  if (!Number.isFinite(n)) return undefined
  return r2(neg ? -n : n)
}

const isTotalRow = (name: string) => /^(grand )?totals?\b|^sum\b/i.test(name.trim())

/** The rows of an administrator's distribution file (CSV or tab-separated), or what is wrong with it. */
export function adminRowsFromCsv(text: string): AdminDistributionRow[] | string {
  const rows = parseCsvRows(text ?? '')
  if (rows.length < 2) return 'The file needs a header row and at least one partner.'
  const header = rows[0].map(norm)
  const col = {} as Record<keyof AdminDistributionRow, number>
  for (const [field, names] of Object.entries(COLUMNS) as [keyof AdminDistributionRow, string[]][]) {
    col[field] = header.findIndex(h => names.includes(h))
  }
  if (col.name < 0 && col.externalId < 0) return 'The file needs a partner column (Partner, Investor or Name) or a partner id.'
  if (col.amount < 0 && col.net < 0 && col.carry < 0) return 'The file needs an amount column (Gross, Distribution or Amount), a Net column or a Carry column.'
  const out: AdminDistributionRow[] = []
  for (const r of rows.slice(1)) {
    const name = (col.name >= 0 ? r[col.name] : '')?.trim() || (col.externalId >= 0 ? r[col.externalId] : '')?.trim() || ''
    if (!name || isTotalRow(name)) continue
    const row: Record<string, unknown> = { name, externalId: (col.externalId >= 0 ? r[col.externalId]?.trim() : '') || name }
    if (col.lpEntityId >= 0 && r[col.lpEntityId]?.trim()) row.lpEntityId = r[col.lpEntityId].trim()
    for (const f of ['amount', 'returnOfCapital', 'preferred', 'profit', 'carry', 'net'] as const) {
      if (col[f] >= 0) {
        const v = readAmount(r[col[f]])
        if (v != null) row[f] = v
      }
    }
    out.push(row as unknown as AdminDistributionRow)
  }
  if (out.length === 0) return 'The file has no partner rows.'
  return out
}

/** Rows given as JSON (the MCP tool), cleaned, or what is wrong with them. */
export function cleanAdminRows(v: unknown): AdminDistributionRow[] | string {
  if (!Array.isArray(v) || v.length === 0) return 'rows must be a list, one entry per partner.'
  if (v.length > 2000) return 'At most 2,000 rows.'
  const out: AdminDistributionRow[] = []
  for (const [i, x] of v.entries()) {
    const name = typeof x?.name === 'string' ? x.name.trim().slice(0, 300) : ''
    if (!name) return `rows[${i}]: name is required`
    const ext = x?.externalId ?? x?.external_id
    const id = x?.lpEntityId ?? x?.lp_entity_id
    const row: AdminDistributionRow = { name, externalId: typeof ext === 'string' && ext.trim() ? ext.trim().slice(0, 200) : name }
    if (typeof id === 'string' && id.trim()) row.lpEntityId = id.trim()
    const fields: [keyof AdminDistributionRow, unknown][] = [
      ['amount', x?.amount ?? x?.gross], ['returnOfCapital', x?.returnOfCapital ?? x?.return_of_capital],
      ['preferred', x?.preferred], ['profit', x?.profit], ['carry', x?.carry], ['net', x?.net],
    ]
    for (const [f, raw] of fields) {
      if (raw == null) continue
      const n = readAmount(raw)
      if (n == null) return `rows[${i}].${f} must be a number`
      ;(row as any)[f] = n
    }
    if (row.amount == null && row.net == null && row.carry == null) return `rows[${i}]: give amount, net or carry`
    out.push(row)
  }
  return out
}

// ── Comparing ────────────────────────────────────────────────────────────────────────────────

interface Stated { name: string; amount?: number; net?: number; carry?: number; returnOfCapital?: number; preferred?: number; profit?: number }

const add = (a: number | undefined, b: number | undefined) => (a == null && b == null ? undefined : r2((a ?? 0) + (b ?? 0)))

export function compareAdminDistribution(args: {
  rows: AdminDistributionRow[]
  expected: ExpectedDistribution
  partners: PartnerRef[]
  links: LinkRef[]
  file?: string
  now?: Date
  tolerance?: number
}): DistributionAdminCheck {
  const { rows, expected } = args
  const tol = args.tolerance ?? DISTRIBUTION_TOLERANCE
  const findings: AdminCheckFinding[] = []
  const matches = matchPartners(rows, args.partners, args.links)

  // The administrator's figures per app partner. A partner may appear twice (an LP line and a carry line).
  const stated = new Map<string, Stated>()
  rows.forEach((row, i) => {
    const id = matches[i].lpEntityId
    if (!id) {
      const total = add(add(row.amount ?? row.net, row.carry), 0) ?? 0
      findings.push({
        severity: 'error', field: 'partner', partner: row.name, stated: total,
        message: `The administrator pays ${row.name} ${money(total)}, but no partner in the app matches that name or id.`,
        causes: [{ text: 'Link the administrator\'s name to the partner (Admin reporting links), or correct the name in the file, then check again.', source: 'Partner matching' }],
      })
      return
    }
    const s = stated.get(id) ?? { name: row.name }
    s.amount = add(s.amount, row.amount)
    s.net = add(s.net, row.net)
    s.carry = add(s.carry, row.carry)
    s.returnOfCapital = add(s.returnOfCapital, row.returnOfCapital)
    s.preferred = add(s.preferred, row.preferred)
    s.profit = add(s.profit, row.profit)
    stated.set(id, s)
  })

  const lineBy = new Map(expected.lines.map(l => [l.lpEntityId, l]))
  const carryBy = new Map(expected.carryLines.map(l => [l.lpEntityId, l]))
  const nameOf = (id: string) => lineBy.get(id)?.name ?? carryBy.get(id)?.name ?? stated.get(id)?.name ?? id
  const carryFree = new Set(expected.carryFree)
  const ids = Array.from(new Set([...lineBy.keys(), ...carryBy.keys(), ...stated.keys()]))

  const amountFindings: AdminCheckFinding[] = []
  const carryFindings: AdminCheckFinding[] = []
  let lpDiff = 0
  let carryDiff = 0

  for (const id of ids) {
    const name = nameOf(id)
    const s = stated.get(id)
    const line = lineBy.get(id)
    const carry = carryBy.get(id)
    const expAmount = line?.amount ?? 0
    const expNet = r2(expAmount - (line?.deductions ?? 0))

    if (!s) {
      const owed = r2(expAmount + (carry?.amount ?? 0))
      if (Math.abs(owed) > tol) {
        findings.push({
          severity: 'error', field: 'partner', partner: name, lpEntityId: id, expected: owed, stated: 0, difference: -owed,
          message: `The books give ${name} ${money(owed)}, but ${name} is not in the administrator's file.`,
        })
        lpDiff -= expAmount
        carryDiff -= carry?.amount ?? 0
      }
      continue
    }

    // The distribution itself: gross when the file gives it, otherwise the net wire against the books' net.
    const useNet = s.amount == null && s.net != null
    const statedAmount = useNet ? s.net! : s.amount
    if (statedAmount != null || expAmount !== 0) {
      const st = statedAmount ?? 0
      const ex = useNet ? expNet : expAmount
      const d = r2(st - ex)
      if (Math.abs(d) > tol) {
        const f: AdminCheckFinding = {
          severity: 'error', field: useNet ? 'net' : 'amount', partner: name, lpEntityId: id, stated: st, expected: ex, difference: d,
          message: ex === 0
            ? `The administrator pays ${name} ${money(st)}, but the books give ${name} nothing on this distribution.`
            : `The administrator's ${FIELD_LABEL[useNet ? 'net' : 'amount']} to ${name} is ${money(st)}, but the books give ${money(ex)} (${money(d)} apart).`,
        }
        amountFindings.push(f)
        findings.push(f)
        lpDiff += d
      }
    }

    if ((s.carry ?? 0) !== 0 || (carry?.amount ?? 0) !== 0) {
      const st = s.carry ?? 0
      const ex = carry?.amount ?? 0
      const d = r2(st - ex)
      if (Math.abs(d) > tol) {
        const f: AdminCheckFinding = {
          severity: 'error', field: 'carry', partner: name, lpEntityId: id, stated: st, expected: ex, difference: d,
          message: ex === 0
            ? `The administrator pays ${name} ${money(st)} of carried interest, but the books' waterfall pays no carry on this distribution.`
            : `The administrator pays ${name} ${money(st)} of carried interest, but the books' waterfall pays ${money(ex)} (${money(d)} apart).`,
        }
        carryFindings.push(f)
        findings.push(f)
        carryDiff += d
      }
    }

    // How the line is characterised: changes the notice and the K-1, not the wire.
    const b = line?.breakdown
    if (b) {
      for (const field of ['returnOfCapital', 'preferred', 'profit'] as const) {
        const st = s[field]
        if (st == null) continue
        const d = r2(st - b[field])
        if (Math.abs(d) <= tol) continue
        const cashTies = !amountFindings.some(f => f.lpEntityId === id)
        findings.push({
          severity: 'warning', field, partner: name, lpEntityId: id, stated: st, expected: b[field], difference: d,
          message: `The administrator's ${FIELD_LABEL[field]} for ${name} is ${money(st)}, but the books' waterfall has ${money(b[field])} (${money(d)} apart).`,
          ...(cashTies ? { causes: [{ text: 'The cash agrees; only the split into return of capital, preferred return and profit differs. That changes the notice and the K-1, not the wire.', source: 'This check' }] } : {}),
        })
      }
    }
  }

  // Likely causes across partners.
  const terms = expected.terms
  if (carryFindings.length && amountFindings.length && Math.abs(r2(lpDiff + carryDiff)) <= tol * (amountFindings.length + carryFindings.length)) {
    const text = `The total agrees: ${money(Math.abs(carryDiff))} moved between the LPs and the GP's carry. ` +
      (terms && terms.kind !== 'none'
        ? `Check the carry rate (${pct(terms.carryRate)}), the preferred return (${pct(terms.prefRate)}) and the catch-up the administrator applied.`
        : 'Check the carry terms the administrator applied.')
    for (const f of [...carryFindings, ...amountFindings]) (f.causes ??= []).push({ text, source: 'Carry terms' })
  }
  const lpAmounts = amountFindings.filter(f => f.field === 'amount' && (f.expected ?? 0) > tol && (f.stated ?? 0) > tol)
  if (lpAmounts.length >= 2 && lpAmounts.length === amountFindings.length) {
    const ratios = lpAmounts.map(f => f.stated! / f.expected!)
    const first = ratios[0]
    if (ratios.every(x => Math.abs(x - first) < 0.0005)) {
      const text = `Every differing line is ${pct(first)} of what the books give, so the administrator split a different amount, not a different allocation. Check the total being distributed.`
      for (const f of lpAmounts) (f.causes ??= []).push({ text, source: 'This check' })
    }
  }
  for (const f of amountFindings) {
    if (f.lpEntityId && carryFree.has(f.lpEntityId) && (f.difference ?? 0) < 0) {
      (f.causes ??= []).push({ text: `The carry terms charge ${f.partner} no carried interest; a line short of the books' looks like carry was taken from it.`, source: 'Carry terms' })
    }
  }
  if (expected.splitMethod === 'pro_rata' && carryFindings.length) {
    for (const f of carryFindings) (f.causes ??= []).push({ text: 'The books split this distribution pro rata, without the waterfall, so they pay no carry on it.', source: 'Distribution' })
  }

  // The totals.
  const adminTotal = r2(Array.from(stated.values()).reduce((s, x) => s + ((x.amount ?? x.net ?? 0) + (x.carry ?? 0)), 0)
    + findings.filter(f => f.field === 'partner' && f.expected == null).reduce((s, f) => s + (f.stated ?? 0), 0))
  const expectedTotal = r2(expected.lines.reduce((s, l) => s + l.amount, 0) + expected.carryLines.reduce((s, l) => s + l.amount, 0))
  const totalDiff = r2(adminTotal - expectedTotal)
  const usesNet = Array.from(stated.values()).some(x => x.amount == null && x.net != null)
  if (Math.abs(totalDiff) > tol) {
    findings.unshift({
      severity: usesNet ? 'warning' : 'error', field: 'total', partner: null, stated: adminTotal, expected: expectedTotal, difference: totalDiff,
      message: `The administrator's file distributes ${money(adminTotal)} in all, but the books' distribution is ${money(expectedTotal)} (${money(totalDiff)} apart).`,
      ...(usesNet ? { causes: [{ text: 'Some lines in the file are net of deductions, so its total is lower than the gross distribution by those deductions.', source: 'This check' }] } : {}),
    })
  }

  const counts = { error: 0, warning: 0, info: 0 }
  for (const f of findings) counts[f.severity]++
  return {
    checkedAt: (args.now ?? new Date()).toISOString(),
    file: args.file ?? 'Administrator\'s distribution file',
    against: expected.against,
    adminTotal,
    expectedTotal,
    partners: rows.length,
    counts,
    tiesOut: counts.error === 0 && counts.warning === 0,
    findings,
  }
}
