import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/accounting/agent-tools', () => ({ resolveVehicle: async (_a: any, _f: string, g: string) => g ?? 'V1' }))

import { characterOf } from '@/lib/pending-actions/distribution'

// declare_distribution's K-1 character, as the Capital accounts page's declare takes it: the three
// parts of the whole distribution, which must add up to its total.
describe('a distribution\'s character from chat', () => {
  it('is left unset unless asked for', () => {
    expect(characterOf({}, 100_000)).toBeUndefined()
  })

  it('takes the three parts when they add up to the total', () => {
    expect(characterOf({ character: { returnOfCapital: 60_000, realizedGain: 35_000, income: 5_000 } }, 100_000))
      .toEqual({ returnOfCapital: 60_000, realizedGain: 35_000, income: 5_000 })
  })

  it('refuses parts that do not add up, or a negative part', () => {
    expect(() => characterOf({ character: { returnOfCapital: 60_000, realizedGain: 30_000, income: 0 } }, 100_000)).toThrow('adds up to 90000, not the total 100000')
    expect(() => characterOf({ character: { returnOfCapital: 110_000, realizedGain: -10_000, income: 0 } }, 100_000)).toThrow('zero or more')
  })
})
