import { describe, it, expect } from 'vitest'
import {
  DEFAULT_FOLLOWUP, followupSchedule, nextStep, normalizeFollowupSettings, parseFollowupUpdate, renderFollowup, stepsToSend,
} from './followups'

const settings = { ...DEFAULT_FOLLOWUP, daysBefore: [7, 2], onDueDate: true, overdueEveryDays: 7, maxOverdue: 2 }
const noBadAddresses = () => null

describe('followupSchedule', () => {
  it('lists every step, earliest first', () => {
    expect(followupSchedule(settings, '2026-12-15', '2026-11-01').map(s => `${s.key}:${s.date}`)).toEqual([
      'b7:2026-12-08', 'b2:2026-12-13', 'd0:2026-12-15', 'o1:2026-12-22', 'o2:2026-12-29',
    ])
  })

  it('leaves out steps on or before the day the request went out', () => {
    expect(followupSchedule(settings, '2026-12-15', '2026-12-13').map(s => s.key)).toEqual(['d0', 'o1', 'o2'])
  })

  it('has no overdue steps when the interval is 0', () => {
    expect(followupSchedule({ ...settings, overdueEveryDays: 0 }, '2026-12-15', null).map(s => s.key)).toEqual(['b7', 'b2', 'd0'])
  })
})

describe('stepsToSend and nextStep', () => {
  const schedule = followupSchedule(settings, '2026-12-15', '2026-11-01')
  it('sends what is due and not yet sent, including a missed day', () => {
    expect(stepsToSend(schedule, '2026-12-14', new Set()).map(s => s.key)).toEqual(['b7', 'b2'])
    expect(stepsToSend(schedule, '2026-12-14', new Set(['b7'])).map(s => s.key)).toEqual(['b2'])
    expect(stepsToSend(schedule, '2026-12-01', new Set())).toEqual([])
  })
  it('names the next step, and none once the schedule is done', () => {
    expect(nextStep(schedule, '2026-12-14', new Set())?.key).toBe('d0')
    expect(nextStep(schedule, '2026-12-30', new Set())).toBeNull()
  })
})

describe('settings', () => {
  it('fills defaults for a missing or partial value', () => {
    expect(normalizeFollowupSettings(null)).toEqual(DEFAULT_FOLLOWUP)
    expect(normalizeFollowupSettings({ daysBefore: [2, 9, 2, 'x'], maxOverdue: 99 })).toMatchObject({ daysBefore: [9, 2], maxOverdue: DEFAULT_FOLLOWUP.maxOverdue })
  })

  it('changes only the fields sent', () => {
    const out = parseFollowupUpdate({ subject: ' New ', daysBefore: [1, 5] }, DEFAULT_FOLLOWUP, noBadAddresses)
    expect(out).toEqual({ value: { ...DEFAULT_FOLLOWUP, subject: 'New', daysBefore: [5, 1] } })
  })

  it('refuses bad values with a reason', () => {
    expect(parseFollowupUpdate({ subject: '' }, DEFAULT_FOLLOWUP, noBadAddresses)).toEqual({ error: 'The subject cannot be empty.' })
    expect(parseFollowupUpdate({ daysBefore: [0] }, DEFAULT_FOLLOWUP, noBadAddresses)).toHaveProperty('error')
    expect(parseFollowupUpdate({ overdueEveryDays: -1 }, DEFAULT_FOLLOWUP, noBadAddresses)).toHaveProperty('error')
    expect(parseFollowupUpdate({ cc: 'nope' }, DEFAULT_FOLLOWUP, () => 'nope')).toEqual({ error: 'Invalid CC address: nope' })
  })

  it('clears copies with an empty string', () => {
    const out = parseFollowupUpdate({ cc: '' }, { ...DEFAULT_FOLLOWUP, cc: 'a@fund.example' }, noBadAddresses)
    expect(out).toEqual({ value: { ...DEFAULT_FOLLOWUP, cc: null } })
  })
})

describe('renderFollowup', () => {
  it('fills placeholders, escapes the HTML and keeps line breaks', () => {
    const r = renderFollowup({ subject: '{{period}} for {{company}}', body: 'Hi {{company}},\nDue {{dueDate}}. <3\n{{fund}} {{unknown}}' },
      { company: 'Acme', period: 'Q3 2026', dueDate: '2026-12-15', fund: 'Example Fund I' })
    expect(r.subject).toBe('Q3 2026 for Acme')
    expect(r.text).toBe('Hi Acme,\nDue December 15, 2026. <3\nExample Fund I {{unknown}}')
    expect(r.html).toBe('Hi Acme,<br>\nDue December 15, 2026. &lt;3<br>\nExample Fund I {{unknown}}')
  })
})

describe('missing metrics and the new switches', () => {
  it('fills {{missingMetrics}} as a list', () => {
    const r = renderFollowup({ subject: 's', body: 'Still to come: {{missingMetrics}}.' }, {
      company: 'Acme', period: 'Q3 2026', dueDate: null, fund: 'Example Fund I', missingMetrics: ['Revenue', 'Cash', 'Burn'],
    })
    expect(r.text).toBe('Still to come: Revenue, Cash and Burn.')
  })

  it('falls back to a general phrase with nothing listed', () => {
    const r = renderFollowup({ subject: 's', body: '{{missingMetrics}}' }, { company: 'Acme', period: 'Q3', dueDate: null, fund: 'F' })
    expect(r.text).toBe('the materials requested')
  })

  it('defaults chasePartial and replyInThread off and checks them', () => {
    expect(normalizeFollowupSettings({})).toMatchObject({ chasePartial: false, replyInThread: false })
    const ok = parseFollowupUpdate({ chasePartial: true, replyInThread: true }, DEFAULT_FOLLOWUP, noBadAddresses)
    expect(ok).toMatchObject({ value: { chasePartial: true, replyInThread: true } })
    expect(parseFollowupUpdate({ chasePartial: 'yes' }, DEFAULT_FOLLOWUP, noBadAddresses)).toHaveProperty('error')
  })
})
