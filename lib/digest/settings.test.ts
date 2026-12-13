import { describe, expect, it } from 'vitest'
import { applyPatch, defaultSetting, dueOn, settingFromRow, DigestSettingsError } from './settings'
import { DIGEST_EVENTS, LEGACY_WEEKLY_EVENTS, defaultEvents } from './events'

const MONDAY = new Date('2026-12-14T13:05:00Z')
const TUESDAY = new Date('2026-12-15T13:05:00Z')

describe('digest settings', () => {
  it('starts off, by email, with the period\'s default events', () => {
    const d = defaultSetting('daily')
    expect(d).toMatchObject({ enabled: false, channels: ['email'], weekday: 1 })
    expect(d.events).toEqual(defaultEvents('daily'))
    expect(defaultEvents('daily')).toContain('approvals')
    expect(defaultEvents('weekly')).toEqual(expect.arrayContaining(LEGACY_WEEKLY_EVENTS))
  })

  it('drops unknown events and channels read back from a row', () => {
    const s = settingFromRow('weekly', { enabled: true, events: ['kpi_moves', 'gone'], channels: ['email', 'fax'], weekday: 3 })
    expect(s.events).toEqual(['kpi_moves'])
    expect(s.channels).toEqual(['email'])
    expect(s.weekday).toBe(3)
  })

  it('refuses rather than guesses', () => {
    const d = defaultSetting('weekly')
    expect(() => applyPatch(d, { events: ['kpi_moves', 'nope'] })).toThrow(/Unknown event: nope/)
    expect(() => applyPatch(d, { channels: ['sms'] })).toThrow(DigestSettingsError)
    expect(() => applyPatch(d, { weekday: 7 })).toThrow(/weekday/)
    expect(() => applyPatch(d, { enabled: 'yes' })).toThrow(/true or false/)
    expect(() => applyPatch(d, { enabled: true, channels: [] })).toThrow(/at least one way/)
    expect(() => applyPatch(d, { enabled: true, events: [] })).toThrow(/at least one event/)
  })

  it('applies only what is sent, de-duplicated', () => {
    const next = applyPatch(defaultSetting('daily'), { enabled: true, channels: ['slack', 'slack', 'email'] })
    expect(next.channels).toEqual(['slack', 'email'])
    expect(next.events).toEqual(defaultEvents('daily'))
  })

  it('daily goes out every day, weekly on its weekday, and never twice in a day', () => {
    const daily = { ...defaultSetting('daily'), enabled: true }
    const weekly = { ...defaultSetting('weekly'), enabled: true, weekday: 1 }
    expect(dueOn(daily, TUESDAY)).toBe(true)
    expect(dueOn(weekly, MONDAY)).toBe(true)
    expect(dueOn(weekly, TUESDAY)).toBe(false)
    expect(dueOn({ ...daily, lastSentOn: '2026-12-15' }, TUESDAY)).toBe(false)
    expect(dueOn({ ...daily, enabled: false }, TUESDAY)).toBe(false)
  })

  it('every event says what access it needs and is a default somewhere', () => {
    for (const e of DIGEST_EVENTS) {
      expect(e.defaults.length, e.key).toBeGreaterThan(0)
      if (e.access) expect(e.access.any.length, e.key).toBeGreaterThan(0)
    }
  })
})
