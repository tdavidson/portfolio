import { describe, expect, it } from 'vitest'
import { numbersIn } from '@/lib/lp-letters/brief'
import { deriveNumber, derivedRule, parseDerivedFormulas } from './derived'
import { checkNumbers, type KnownValue } from './verify'

const KNOWN: KnownValue[] = [
  { value: 4_000_000, label: 'NAV', source: 'Figure set', kind: 'amount' },
  { value: 2_500_000, label: 'Acme: cost', source: 'Figure set', kind: 'amount' },
  { value: 5_000_000, label: 'Acme: value', source: 'Figure set', kind: 'amount' },
  { value: 3_200_000, label: 'Prior quarter NAV', source: 'Figure set', kind: 'amount' },
]
const inputs = KNOWN.map(k => ({ value: k.value, label: k.label }))
const first = (t: string) => numbersIn(t)[0]

describe('allowed derived figures', () => {
  it('keeps only known formulas, once each', () => {
    expect(parseDerivedFormulas(['share', 'multiple', 'bogus', 'share'])).toEqual(['multiple', 'share'])
    expect(parseDerivedFormulas(null)).toEqual([])
  })

  it('tells the writer none are allowed by default, and names the list otherwise', () => {
    expect(derivedRule([])).toMatch(/do not derive new figures/)
    expect(derivedRule(['multiple'])).toMatch(/multiple \(/)
  })

  it('finds a multiple, a percent change and a share only when allowed', () => {
    expect(deriveNumber(first('2.0x'), 'multiple', inputs, ['multiple'])?.formula).toBe('multiple')
    expect(deriveNumber(first('2.0x'), 'multiple', inputs, [])).toBeNull()
    expect(deriveNumber(first('25%'), 'percent', inputs, ['percent_change'])?.formula).toBe('percent_change')
    expect(deriveNumber(first('50%'), 'percent', inputs, ['share'])?.formula).toBe('share')
  })

  it('reports an allowed derivation as a warning, and anything else as a failure', () => {
    const text = '## Portfolio\nAcme is carried at 2.0x its cost. NAV rose 25% in the quarter. We hold 7.3x elsewhere.'
    const off = checkNumbers(text, KNOWN, [])
    expect(off.findings.filter(f => f.severity === 'failure').map(f => f.quote)).toEqual(['2.0x', '25%', '7.3x'])
    const on = checkNumbers(text, KNOWN, [], ['multiple', 'percent_change'])
    expect(on.findings.filter(f => f.kind === 'derived_figure').map(f => f.quote)).toEqual(['2.0x', '25%'])
    expect(on.findings.filter(f => f.severity === 'failure').map(f => f.quote)).toEqual(['7.3x'])
    expect(on.stats.derived).toBe(2)
  })
})
