import { describe, expect, it } from 'vitest'
import { cadenceDue, parseCadence, parseEntryMode } from './cadence'

describe('cadenceDue', () => {
  it('prices every day, never, or on the chosen weekday', () => {
    expect(cadenceDue('daily', null, '2026-02-11')).toBe(true)
    expect(cadenceDue('on_demand', null, '2026-03-31')).toBe(false)
    // 2026-02-13 is a Friday.
    expect(cadenceDue('weekly', 5, '2026-02-13')).toBe(true)
    expect(cadenceDue('weekly', 1, '2026-02-13')).toBe(false)
    expect(cadenceDue('weekly', null, '2026-02-13')).toBe(true)
  })
  it('finds month, quarter and year ends, leap years included', () => {
    expect(cadenceDue('month_end', null, '2028-02-29')).toBe(true)
    expect(cadenceDue('month_end', null, '2026-02-27')).toBe(false)
    expect(cadenceDue('quarter_end', null, '2026-06-30')).toBe(true)
    expect(cadenceDue('quarter_end', null, '2026-05-31')).toBe(false)
    expect(cadenceDue('year_end', null, '2026-12-31')).toBe(true)
    expect(cadenceDue('year_end', null, '2026-09-30')).toBe(false)
  })
  it('reads an unknown or missing setting as daily', () => {
    expect(parseCadence(undefined)).toBe('daily')
    expect(parseCadence('weekly')).toBe('weekly')
  })
})

describe('parseEntryMode', () => {
  it('stages drafts unless the fund chose otherwise', () => {
    expect(parseEntryMode(undefined)).toBe('draft')
    expect(parseEntryMode('nonsense')).toBe('draft')
    expect(parseEntryMode('post')).toBe('post')
    expect(parseEntryMode('off')).toBe('off')
  })
})
