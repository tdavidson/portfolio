import { describe, expect, it } from 'vitest'
import { canonical, hashFigures, type FigureSetContents } from './figure-set'
import { finalRefusal, type LetterChecks } from './gate'
import { checkProblemFlags } from '@/lib/lp-letters/review'

const figures = (nav: number): FigureSetContents => ({
  quarter_end: '2026-09-30',
  vehicle: {
    committed: { value: 2_000_000, as_of: '2026-09-30', source: 'Commitments' },
    nav: { value: nav, as_of: '2026-09-30', source: 'Books' },
  } as any,
  holdings: [],
})

describe('figure set hash', () => {
  it('ignores key order and changes with any figure', () => {
    expect(canonical({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(canonical({ a: [2, { c: 4, d: 3 }], b: 1 }))
    expect(hashFigures(figures(1_000_000))).toBe(hashFigures(figures(1_000_000)))
    expect(hashFigures(figures(1_000_000))).not.toBe(hashFigures(figures(1_000_001)))
  })
})

describe('the final gate', () => {
  const checks = (mode: 'advisory' | 'required', problems: string[]): LetterChecks => ({
    mode, quarterEnd: '2026-09-30', vehicleId: 'v1', reconciliation: null, figureSet: null, verification: null, problems,
  })

  it('refuses only a required vehicle with problems', () => {
    expect(finalRefusal(checks('advisory', ['Unreconciled: 1 open break.']))).toBeNull()
    expect(finalRefusal(checks('required', []))).toBeNull()
    expect(finalRefusal(checks('required', ['Unreconciled: 1 open break.']))).toMatch(/requires reconciled figures/)
  })

  it('puts problems on the draft as letter-wide flags', () => {
    const flags = checkProblemFlags({ checks: { status: 'unreconciled', mode: 'advisory', figure_set: null, problems: ['The figure set is stale: x.', 'Unreconciled: 1 open break.'] } })
    expect(flags.map(f => f.kind)).toEqual(['stale_figures', 'unreconciled'])
    expect(flags.every(f => f.section_id === null)).toBe(true)
  })
})
