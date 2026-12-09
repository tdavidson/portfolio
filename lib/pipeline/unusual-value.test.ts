import { describe, expect, it } from 'vitest'
import { findUnusualValue, periodKey } from './unusual-value'

const prev = (value: number) => ({ value, periodLabel: 'Q2 2026' })

describe('findUnusualValue', () => {
  it('passes an ordinary move', () => {
    expect(findUnusualValue('currency', 120_000, prev(100_000))).toBeNull()
  })

  it('flags a units slip before a jump', () => {
    expect(findUnusualValue('currency', 2_500_000_000, prev(2_500_000))?.check).toBe('units')
    expect(findUnusualValue('currency', 2_510, prev(2_500_000))?.check).toBe('units')
  })

  it('flags a jump of three times or more, either way', () => {
    expect(findUnusualValue('number', 300, prev(100))?.check).toBe('jump')
    expect(findUnusualValue('number', 30, prev(100))?.check).toBe('jump')
    expect(findUnusualValue('number', 290, prev(100))).toBeNull()
  })

  it('does not call a ratio on tiny values', () => {
    expect(findUnusualValue('number', 0.9, prev(0.1))).toBeNull()
  })

  it('flags a change of sign', () => {
    const f = findUnusualValue('currency', -50_000, prev(40_000))
    expect(f?.check).toBe('sign')
    expect(f?.reason).toContain('40,000 in Q2 2026')
  })

  it('checks percentages on points', () => {
    expect(findUnusualValue('percentage', 85, prev(30))?.check).toBe('points')
    expect(findUnusualValue('percentage', 60, prev(30))).toBeNull()
  })

  it('needs a previous value and a number', () => {
    expect(findUnusualValue('currency', 100, null)).toBeNull()
    expect(findUnusualValue('currency', null, prev(100))).toBeNull()
    expect(findUnusualValue('text', 100, prev(1))).toBeNull()
    expect(findUnusualValue('currency', 0, prev(100))).toBeNull()
  })
})

describe('periodKey', () => {
  it('orders month, quarter and year periods', () => {
    expect(periodKey({ year: 2026, month: 2 })).toBeLessThan(periodKey({ year: 2026, quarter: 1 }))
    expect(periodKey({ year: 2025, quarter: 4 })).toBe(periodKey({ year: 2025 }))
    expect(periodKey({ year: 2025 })).toBeLessThan(periodKey({ year: 2026, month: 1 }))
  })
})
