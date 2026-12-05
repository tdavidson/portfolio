import { describe, expect, it } from 'vitest'
import { compareComposition, custodianOf, type CompositionLine } from './service'

const line = (key: string, valueUsd: number | null, pct: number | null = null): CompositionLine =>
  ({ key, label: key, valueUsd, pct, tokens: 1, units: null, priceUsd: null })

describe('compareComposition', () => {
  it('adds each line\'s earlier value and change, and keeps a line that is gone at zero', () => {
    const out = compareComposition([line('majors', 150, 75), line('defi', 50, 25)], [line('majors', 100, 50), line('stables', 100, 50)])
    expect(out.map(l => [l.key, l.valueUsd, l.priorValueUsd, l.changeUsd])).toEqual([
      ['majors', 150, 100, 50],
      ['defi', 50, 0, 50],
      ['stables', 0, 100, -100],
    ])
  })
  it('leaves the change empty when either side has no value', () => {
    const out = compareComposition([line('a', null)], [line('a', 10)])
    expect(out[0].changeUsd).toBeNull()
  })
})

describe('custodianOf', () => {
  it('reads an exchange account by its provider and everything else as on chain', () => {
    expect(custodianOf({ kind: 'exchange', provider: 'gemini', label: 'Exchange account' })).toEqual(['exchange:gemini', 'Exchange (Exchange account)'])
    expect(custodianOf({ kind: 'onchain', provider: 'zerion' })[0]).toBe('onchain')
    expect(custodianOf(undefined)[0]).toBe('onchain')
  })
})
