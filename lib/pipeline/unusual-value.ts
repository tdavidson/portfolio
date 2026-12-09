// Unusual values: a reported figure far from the company's last one for the same metric.
//
// The pipeline writes the value as usual and raises a review beside it, so a slip (thousands read as
// millions, a lost minus sign, a year's figure read as a quarter's) is looked at before it reaches a
// letter or a report card. Nothing is held back. See docs/spec/portfolio-monitoring.md §1.

import type { ValueType } from '@/lib/types/database'

export type UnusualCheck = 'units' | 'jump' | 'sign' | 'points'

export interface UnusualValueFinding {
  check: UnusualCheck
  /** One sentence for the review card. */
  reason: string
}

/** A ratio this close to 1,000 or 1/1,000 reads as a units slip rather than a real move. */
const UNITS_TOLERANCE = 0.05
/** A move of this many times (or one over it) is a jump. */
const JUMP_RATIO = 3
/** Values smaller than this in absolute size are too small to call a ratio on. */
const JUMP_FLOOR = 1
/** A percentage moving this many points is unusual. */
const POINTS_LIMIT = 50

function near(ratio: number, target: number): boolean {
  return Math.abs(ratio - target) <= target * UNITS_TOLERANCE
}

function fmt(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString('en-US') : n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/**
 * Compare a new value with the previous period's. Returns the first check that fires, in the order
 * units, sign, jump (points for percentages), or null when the value looks ordinary or there is
 * nothing to compare with.
 */
export function findUnusualValue(
  valueType: ValueType,
  value: number | null | undefined,
  previous: { value: number | null | undefined; periodLabel: string } | null,
): UnusualValueFinding | null {
  if (valueType === 'text') return null
  if (value == null || !Number.isFinite(value)) return null
  if (!previous || previous.value == null || !Number.isFinite(previous.value)) return null
  const prev = previous.value
  const was = `${fmt(prev)} in ${previous.periodLabel}`

  if (valueType === 'percentage') {
    const moved = Math.abs(value - prev)
    if (moved >= POINTS_LIMIT) {
      return { check: 'points', reason: `Moved ${fmt(moved)} points from ${was}.` }
    }
    return null
  }

  if (prev !== 0 && value !== 0 && Math.sign(prev) !== Math.sign(value)) {
    return { check: 'sign', reason: `Changed sign from ${was}.` }
  }

  if (prev === 0 || value === 0) return null
  const ratio = Math.abs(value / prev)
  if (near(ratio, 1000) || near(ratio, 1 / 1000)) {
    return { check: 'units', reason: `About ${ratio > 1 ? '1,000 times' : 'a thousandth of'} ${was}; check the units.` }
  }
  if (Math.abs(prev) >= JUMP_FLOOR && Math.abs(value) >= JUMP_FLOOR && (ratio >= JUMP_RATIO || ratio <= 1 / JUMP_RATIO)) {
    const times = ratio >= 1 ? ratio : 1 / ratio
    return { check: 'jump', reason: `${ratio >= 1 ? 'Up' : 'Down'} ${fmt(Math.round(times * 10) / 10)} times from ${was}.` }
  }
  return null
}

/** Sort key for a period, so "the most recent earlier period" can be found. Month beats quarter beats year. */
export function periodKey(p: { year: number; quarter?: number | null; month?: number | null }): number {
  const month = p.month ?? (p.quarter != null ? p.quarter * 3 : 12)
  return p.year * 100 + month
}
