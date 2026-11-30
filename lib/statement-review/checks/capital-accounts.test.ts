import { describe, expect, it } from 'vitest'
import { capitalAccounts } from './capital-accounts'
import { acme, ctx, northwind, pkg } from './fixtures'
import { runChecks } from '../run'
import { causesFor } from '../causes'
import type { Shadow, ShadowCapitalAccount, ShadowTerms } from '../types'

const acmeBooks: ShadowCapitalAccount = { beginning: 500_000, ending: 590_000, managementFee: -5_000, expenses: -5_000, income: 10_000, realized: 0, unrealized: 40_000, other: 0 }
const northwindBooks: ShadowCapitalAccount = { beginning: 250_000, ending: 295_000, managementFee: -2_500, expenses: -2_500, income: 5_000, realized: 0, unrealized: 20_000, other: 0 }

function shadow(over: { acme?: Partial<ShadowCapitalAccount>; terms?: ShadowTerms | null } = {}): Shadow {
  return {
    partners: [
      { lpEntityId: 'lp-acme', name: 'Acme Partners LP', contributions: 100_000, distributions: 50_000, carry: 0, account: { ...acmeBooks, ...over.acme } },
      { lpEntityId: 'lp-northwind', name: 'Northwind Capital', contributions: 50_000, distributions: 25_000, carry: 0, account: northwindBooks },
    ],
    cash: null, holdings: null, accounts: null, terms: over.terms ?? null,
  }
}

const terms = (over: Partial<ShadowTerms> = {}): ShadowTerms => ({
  basis: 'commitment', commitments: { 'lp-acme': 1_000_000, 'lp-northwind': 500_000 }, partnerTerms: [],
  fees: null, carry: { kind: 'none', rate: 0, recipients: [], carryFree: [] }, ...over,
})

describe('capital accounts against the books', () => {
  it('passes when every line ties', () => {
    const r = capitalAccounts({ pkg: pkg(), shadow: shadow() }, ctx)
    expect(r.outcome.ran).toBe(true)
    expect(r.findings).toEqual([])
  })

  it('flags a line that differs and names it', () => {
    const r = capitalAccounts({ pkg: pkg(), shadow: shadow({ acme: { income: 9_000, ending: 589_000 } }) }, ctx)
    expect(r.findings.map(f => f.line)).toEqual(['allocations.income', 'ending'])
    expect(r.findings[0].message).toContain("Acme Partners LP's income allocated is 10,000.00, but the books show 9,000.00")
  })

  it('leaves the fee to the fee schedule check when the vehicle has one', () => {
    const r = capitalAccounts({ pkg: pkg(), shadow: shadow({ acme: { managementFee: -6_000 }, terms: terms({ fees: [] }) }) }, ctx)
    expect(r.findings).toEqual([])
    expect(r.outcome.note).toContain('fee schedule')
  })

  it("says so when the books hold no capital activity", () => {
    const r = capitalAccounts({ pkg: pkg(), shadow: { partners: null, cash: null, holdings: null, accounts: null } }, ctx)
    expect(r.outcome.ran).toBe(false)
  })
})

describe('likely causes', () => {
  it('explains an ending break by the line breaks', () => {
    const r = runChecks({ pkg: pkg(), shadow: shadow({ acme: { income: 9_000, ending: 589_000 } }) }, { amount: 100, navShare: 0 })
    const ending = r.findings.find(f => f.check === 'capital_accounts' && f.line === 'ending')!
    expect(ending.causes?.[0].text).toBe('The differences in income account for all of it.')
  })

  it('cites a partner the terms leave out of a category', () => {
    const t = terms({ partnerTerms: [{ lpEntityId: 'lp-acme', category: 'income', participates: false, weightOverride: null, rateOverride: null }] })
    const r = runChecks({ pkg: pkg(), shadow: shadow({ acme: { income: 0, ending: 580_000 }, terms: t }) }, { amount: 100, navShare: 0 })
    const income = r.findings.find(f => f.check === 'capital_accounts' && f.line === 'allocations.income')!
    expect(income.causes?.map(c => c.source)).toContain('Allocation terms')
    expect(income.causes?.[0].text).toContain('leave Acme Partners LP out of income')
  })

  it('spots a fee charged in a different period', () => {
    const t = terms({ fees: [{ lpEntityId: 'lp-acme', fee: 5_000 }, { lpEntityId: 'lp-northwind', fee: 2_500 }] })
    const p = pkg({ partners: [acme({ allocations: { income: 10_000, expenses: -5_000, managementFee: 0, unrealized: 40_000 }, ending: 595_000 }), northwind()] })
    const r = runChecks({ pkg: p, shadow: shadow({ terms: t }) }, { amount: 100, navShare: 0 })
    const fee = r.findings.find(f => f.check === 'management_fee')!
    expect(fee.causes?.some(c => c.source === 'Fee schedule' && c.text.includes('one fee period'))).toBe(true)
  })

  it('tells a restated administrator from changed books on the beginning balance', () => {
    const input = {
      pkg: pkg({ partners: [acme({ beginning: 510_000, ending: 600_000 }), northwind()] }),
      shadow: shadow(),
      prior: { periodEnd: '2026-06-30', partners: [acme({ ending: 500_000 })], signedOff: true },
    }
    const r = runChecks(input, { amount: 100, navShare: 0 })
    const beginning = r.findings.find(f => f.line === 'beginning')!
    const causes = causesFor(beginning, r.findings, input)
    expect(causes[0].text).toContain('the administrator has restated its earlier figures')
    expect(causes[0].source).toBe('Review of 2026-06-30, signed off')
  })
})
