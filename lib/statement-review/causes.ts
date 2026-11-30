// What could explain a finding: suggestions read from the vehicle's terms, its fee schedule and the
// last review, attached to the findings they bear on. Pure.
//
// A cause is something to look at first, never a verdict. Each names the record it was read from,
// so the reviewer can open it, and none is invented from the difference alone: a cause appears only
// when a record says something about that partner and that line.

import { fmt, tolerance } from './compare'
import type { CheckInput } from './checks/shared'
import type { Cause, Finding, ShadowPartnerTerm, TermsCategory } from './types'

const r2 = (n: number) => Math.round(n * 100) / 100
const near = (a: number, b: number, terms = 2) => Math.abs(Math.abs(a) - Math.abs(b)) <= tolerance(terms)
const pct = (n: number) => `${r2(n * 100)}%`

/** The terms category a capital-account line is allocated under. */
const LINE_CATEGORY: Record<string, { category: TermsCategory; label: string }> = {
  'allocations.managementFee': { category: 'management_fee', label: 'the management fee' },
  'allocations.expenses': { category: 'partnership_expense', label: 'partnership expenses' },
  'allocations.income': { category: 'income', label: 'income' },
  'allocations.realized': { category: 'realized_gain', label: 'realized gains' },
  'allocations.unrealized': { category: 'valuation', label: 'unrealized gains' },
  'allocations.carry': { category: 'carried_interest', label: 'carried interest' },
}

/** How a line's difference moves the ending balance: distributions are stated positive and reduce it. */
const ENDING_SIGN: Record<string, number> = {
  beginning: 1, contributions: 1, distributions: -1,
  'allocations.managementFee': 1, 'allocations.expenses': 1, 'allocations.income': 1,
  'allocations.realized': 1, 'allocations.unrealized': 1, 'allocations.carry': 1,
}

const LINE_LABEL: Record<string, string> = {
  beginning: 'beginning capital', contributions: 'contributions', distributions: 'distributions',
  'allocations.managementFee': 'management fee', 'allocations.expenses': 'expenses', 'allocations.income': 'income',
  'allocations.realized': 'realized gain', 'allocations.unrealized': 'unrealized gain', 'allocations.carry': 'carried interest',
}

function termCauses(name: string, term: ShadowPartnerTerm | undefined, label: string): Cause[] {
  if (!term) return []
  const out: Cause[] = []
  if (!term.participates) out.push({ text: `The allocation terms leave ${name} out of ${label}, so the books allocate them none of it. Check whether the administrator applied that.`, source: 'Allocation terms' })
  if (term.rateOverride != null) out.push({ text: `The terms set a negotiated rate of ${pct(term.rateOverride)} for ${name} on ${label} (a side letter). Check the administrator used it.`, source: 'Allocation terms' })
  if (term.weightOverride != null) out.push({ text: `The terms give ${name} a negotiated weight of ${pct(term.weightOverride)} in ${label}. Check the administrator used it.`, source: 'Allocation terms' })
  return out
}

/** The causes for one finding, given every finding of the run (an ending break reads the others). */
export function causesFor(f: Finding, all: Finding[], input: CheckInput): Cause[] {
  if (f.subject.kind !== 'partner' || !f.subject.id || f.difference == null) return []
  const id = f.subject.id
  const name = f.subject.label
  const terms = input.shadow?.terms ?? null
  const line = f.line
  const out: Cause[] = []

  if (line && LINE_CATEGORY[line] && terms) {
    const { category, label } = LINE_CATEGORY[line]
    const term = terms.partnerTerms.find(t => t.lpEntityId === id && t.category === category)
    // The allocation check already says when the terms leave a partner out; don't say it twice.
    const causes = termCauses(name, term, label).filter(c => !(f.check === 'allocation' && c.text.includes(' out of ')))
    out.push(...causes)

    if (category === 'management_fee' && terms.fees) {
      const fee = terms.fees.find(x => x.lpEntityId === id)?.fee ?? 0
      if (fee > 0.01 && near(f.difference, fee)) {
        out.push({ text: `The difference is exactly ${name}'s fee for one fee period (${fmt(fee)}). The administrator may have charged it in a different period.`, source: 'Fee schedule' })
      }
    }
    if (category === 'carried_interest' && terms.carry.carryFree.includes(id)) {
      out.push({ text: `The carry terms charge ${name} no carried interest.`, source: 'Carry terms' })
    }
    if (!causes.length && category !== 'management_fee' && category !== 'carried_interest') {
      const basis = terms.basis === 'capital_balance' ? 'capital balances' : 'commitments'
      out.push({ text: `The books split ${label} on ${basis}. Check the administrator split it the same way, and on the same commitments.`, source: 'Allocation terms' })
    }
  }

  if (line === 'beginning') {
    const prior = input.prior?.partners.find(p => p.lpEntityId === id)
    if (prior?.ending != null && f.stated != null && f.expected != null) {
      const review = `Review of ${input.prior!.periodEnd}${input.prior!.signedOff ? ', signed off' : ''}`
      if (near(prior.ending, f.stated)) {
        out.push({ text: `The administrator's beginning carries on from the ${fmt(prior.ending)} it stated at ${input.prior!.periodEnd}, so the books have changed for an earlier period since. Look for entries posted before ${input.pkg.periodStart} after that review.`, source: review })
      } else if (near(prior.ending, f.expected)) {
        out.push({ text: `The books carry on from the ${fmt(prior.ending)} the administrator stated at ${input.prior!.periodEnd}, so the administrator has restated its earlier figures. Ask what changed.`, source: review })
      }
    }
  }

  if (line === 'ending') {
    const parts = all.filter(o => o !== f && o.subject.id === id && o.line && o.line !== 'ending' && o.difference != null && ENDING_SIGN[o.line] != null)
    const seen = new Set<string>()
    const unique = parts.filter(o => { if (seen.has(o.line!)) return false; seen.add(o.line!); return true })
    const explained = r2(unique.reduce((s, o) => s + ENDING_SIGN[o.line!] * o.difference!, 0))
    if (unique.length) {
      const named = unique.map(o => LINE_LABEL[o.line!] ?? o.line).join(', ')
      if (Math.abs(r2(f.difference - explained)) <= tolerance(unique.length + 1)) {
        out.push({ text: `The differences in ${named} account for all of it.`, source: 'This review' })
      } else {
        out.push({ text: `The differences in ${named} account for ${fmt(explained)} of it; ${fmt(r2(f.difference - explained))} is in lines the package doesn't state.`, source: 'This review' })
      }
    }
    const other = input.shadow?.partners?.find(p => p.lpEntityId === id)?.account?.other ?? 0
    if (Math.abs(other) > 0.01) {
      out.push({ text: `The books post ${fmt(other)} to ${name} in transfers, FX translation or unclassified lines the package has no line for.`, source: 'Books' })
    }
  }
  return out
}

/** Attach each finding's causes. Findings with none are left as they are. */
export function withCauses(findings: Finding[], input: CheckInput): Finding[] {
  return findings.map(f => {
    const causes = causesFor(f, findings, input)
    return causes.length ? { ...f, causes } : f
  })
}
