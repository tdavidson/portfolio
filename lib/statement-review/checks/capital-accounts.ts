// Capital accounts vs books: each partner's capital account, line by line, against the same
// partner's account in the app's books for the period. The shadow reconciliation itself.
//
// Contributions and distributions are compared by ledger_flows and carried interest by carry, so
// this check takes the rest: beginning and ending capital, and the income, expense and gain
// allocations. The management fee is compared here only when the vehicle has no fee schedule;
// with one, the management_fee check already compares the package with what the schedule books.
// Runs only where the books hold capital activity for the vehicle.

import { citesFor, compare } from '../compare'
import type { Finding, PartnerStatement, ShadowCapitalAccount } from '../types'
import { partnerSubject, push, type Check } from './shared'

type Line = { field: string; label: string; stated: (p: PartnerStatement) => number | undefined; books: (a: ShadowCapitalAccount) => number }

export const CAPITAL_LINES: Line[] = [
  { field: 'beginning', label: 'beginning capital', stated: p => p.beginning, books: a => a.beginning },
  { field: 'allocations.managementFee', label: 'management fee', stated: p => p.allocations?.managementFee, books: a => a.managementFee },
  { field: 'allocations.expenses', label: 'expenses allocated', stated: p => p.allocations?.expenses, books: a => a.expenses },
  { field: 'allocations.income', label: 'income allocated', stated: p => p.allocations?.income, books: a => a.income },
  { field: 'allocations.realized', label: 'realized gain', stated: p => p.allocations?.realized, books: a => a.realized },
  { field: 'allocations.unrealized', label: 'unrealized gain', stated: p => p.allocations?.unrealized, books: a => a.unrealized },
  { field: 'ending', label: 'ending capital', stated: p => p.ending, books: a => a.ending },
]

const ZERO: ShadowCapitalAccount = { beginning: 0, ending: 0, managementFee: 0, expenses: 0, income: 0, realized: 0, unrealized: 0, other: 0 }

export const capitalAccounts: Check = ({ pkg, shadow }, ctx) => {
  const findings: Finding[] = []
  const no = (note: string) => ({ outcome: { check: 'capital_accounts' as const, ran: false, compared: 0, note }, findings })
  const partners = pkg.partners ?? []
  if (!partners.length) return no('The package has no partner capital accounts.')
  if (!shadow?.partners) return no("The app's books hold no capital activity for this vehicle to compare with.")
  if (!shadow.partners.some(p => p.account)) return no("The books' capital accounts couldn't be built for the period.")

  const feeBySchedule = !!shadow.terms?.fees
  const lines = CAPITAL_LINES.filter(l => !(feeBySchedule && l.field === 'allocations.managementFee'))
  const books = new Map(shadow.partners.map(p => [p.lpEntityId, p.account ?? ZERO]))
  let compared = 0
  let unmatched = 0
  for (const p of partners) {
    if (!p.lpEntityId) { unmatched++; continue }
    const a = books.get(p.lpEntityId) ?? ZERO
    for (const line of lines) {
      const stated = line.stated(p)
      if (stated == null) continue
      compared++
      push(findings, compare(ctx, {
        check: 'capital_accounts', subject: partnerSubject(p), stated, expected: line.books(a),
        message: (s, e, d) => `${p.name}'s ${line.label} is ${s}, but the books show ${e} (${d} apart).`,
        cites: citesFor(p, [line.field]), line: line.field,
      }))
    }
  }
  const notes = [
    unmatched ? `${unmatched} partner${unmatched === 1 ? ' is' : 's are'} not matched to a partner in the app, so their capital accounts weren't compared.` : '',
    feeBySchedule ? 'The management fee is compared with the fee schedule by the management fee check.' : '',
  ].filter(Boolean).join(' ')
  if (!compared && !unmatched) return no('The package states no beginning or ending capital or allocations by partner.')
  return { outcome: { check: 'capital_accounts', ran: compared > 0, compared, ...(notes ? { note: notes } : {}) }, findings }
}
