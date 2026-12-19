import { describe, expect, it } from 'vitest'
import { takeForIntake } from './filter'
import { intakeReturn, isMailboxAddress, parseIntakeReturn } from './oauth'

describe('deal intake mailbox', () => {
  const conn = { email: 'deals@fund.example', mailboxAddress: null }

  it('takes every received message, whoever sent it', () => {
    expect(takeForIntake({ from: 'Jane Doe <jane@startup.example>' }, conn, false)).toBe(true)
    expect(takeForIntake({ from: 'someone@gmail.com' }, conn, false)).toBe(true)
  })

  it('skips its own sent mail and copies of its own replies', () => {
    expect(takeForIntake({ from: 'jane@startup.example' }, conn, true)).toBe(false)
    expect(takeForIntake({ from: 'Deals <DEALS@fund.example>' }, conn, false)).toBe(false)
    expect(takeForIntake({ from: 'newdeals@fund.example' }, conn, false)).toBe(true)
  })

  it('compares against the shared mailbox when one is read', () => {
    const shared = { email: 'admin@fund.example', mailboxAddress: 'deals@fund.example' }
    expect(takeForIntake({ from: 'deals@fund.example' }, shared, false)).toBe(false)
    expect(takeForIntake({ from: 'admin@fund.example' }, shared, false)).toBe(true)
  })

  it('carries the intake flow and its shared mailbox through the sign-in return path', () => {
    expect(parseIntakeReturn('/settings#mailbox')).toBeNull()
    expect(parseIntakeReturn(intakeReturn(null))).toEqual({ sharedMailbox: null })
    expect(parseIntakeReturn(intakeReturn('Deals@Fund.example'))).toEqual({ sharedMailbox: 'deals@fund.example' })
    expect(parseIntakeReturn('/settings?intake=1&shared=not-an-address#deal-intake')).toEqual({ sharedMailbox: null })
  })

  it('accepts only plain addresses as a shared mailbox', () => {
    expect(isMailboxAddress('deals@fund.example')).toBe(true)
    expect(isMailboxAddress('Deals <deals@fund.example>')).toBe(false)
    expect(isMailboxAddress('deals@fund')).toBe(false)
  })
})
