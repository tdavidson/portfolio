import { describe, expect, it } from 'vitest'
import { allocateCutoverCost } from './cutover'

describe('allocateCutoverCost', () => {
  it('gives stablecoins cost at face and splits the rest among the other tokens by value', () => {
    // A lump that cost 100,000 now holds 20,000 of stablecoins and 10,000 of other tokens.
    const parts = allocateCutoverCost(100_000, [
      { value: 20_000, cashEquivalent: true },
      { value: 6_000, cashEquivalent: false },
      { value: 4_000, cashEquivalent: false },
    ])
    expect(parts).toEqual([20_000, 48_000, 32_000])
    expect(parts.reduce((s, p) => s + p, 0)).toBe(100_000)
  })

  it('scales the stablecoins down when they are worth more than the whole cost', () => {
    const parts = allocateCutoverCost(10_000, [
      { value: 15_000, cashEquivalent: true },
      { value: 5_000, cashEquivalent: true },
      { value: 1_000, cashEquivalent: false },
    ])
    expect(parts).toEqual([7_500, 2_500, 0])
  })

  it('splits by value as before when there are no stablecoins, or only stablecoins', () => {
    expect(allocateCutoverCost(900, [{ value: 200, cashEquivalent: false }, { value: 100, cashEquivalent: false }])).toEqual([600, 300])
    expect(allocateCutoverCost(900, [{ value: 200, cashEquivalent: true }, { value: 100, cashEquivalent: true }])).toEqual([600, 300])
  })

  it('splits the leftover equally when the other tokens have no value', () => {
    expect(allocateCutoverCost(1_000, [
      { value: 400, cashEquivalent: true },
      { value: 0, cashEquivalent: false },
      { value: 0, cashEquivalent: false },
    ])).toEqual([400, 300, 300])
  })

  it('moves nothing when there is no cost', () => {
    expect(allocateCutoverCost(0, [{ value: 5, cashEquivalent: true }])).toEqual([0])
  })
})
