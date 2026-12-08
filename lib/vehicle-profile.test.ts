import { describe, it, expect } from 'vitest'
import { EMPTY_PROFILE, addressFromRow, formatAddress, lpReportingDueDate, parseAddress, parseProfilePatch, profileFromRow } from './vehicle-profile'

describe('parseProfilePatch', () => {
  it('takes camelCase or snake_case keys and leaves absent ones alone', () => {
    expect(parseProfilePatch({ strategy: 'venture', lpReportDaysQuarterly: 45 })).toEqual({ update: { strategy: 'venture', lp_report_days_quarterly: 45 } })
    expect(parseProfilePatch({ lp_report_days_annual: '120' })).toEqual({ update: { lp_report_days_annual: 120 } })
    expect(parseProfilePatch({})).toEqual({ update: {} })
  })

  it('clears a field on null or an empty string', () => {
    expect(parseProfilePatch({ strategy: '', administrator: null, lp_report_days_quarterly: null }))
      .toEqual({ update: { strategy: null, administrator: null, lp_report_days_quarterly: null } })
  })

  it('trims the administrator and refuses one that is too long', () => {
    expect(parseProfilePatch({ administrator: '  Acme Fund Services ' })).toEqual({ update: { administrator: 'Acme Fund Services' } })
    expect(parseProfilePatch({ administrator: 'x'.repeat(201) })).toHaveProperty('error')
  })

  it('refuses an unknown strategy and a day count outside 1 to 365', () => {
    expect(parseProfilePatch({ strategy: 'hedge' })).toHaveProperty('error')
    for (const bad of [0, 366, 1.5, 'soon']) expect(parseProfilePatch({ lpReportDaysQuarterly: bad }), String(bad)).toHaveProperty('error')
  })
})

describe('lpReportingDueDate', () => {
  const profile = { ...EMPTY_PROFILE, lpReportDaysQuarterly: 45, lpReportDaysAnnual: 90 }

  it('counts the quarterly window from a March, June or September quarter-end', () => {
    expect(lpReportingDueDate(profile, '2026-09-30')).toBe('2026-11-14')
    expect(lpReportingDueDate(profile, '2026-03-31')).toBe('2026-05-15')
  })

  it('uses the annual window for the December quarter-end, across the year', () => {
    expect(lpReportingDueDate(profile, '2026-12-31')).toBe('2027-03-31')
  })

  it('is null when the profile does not say', () => {
    expect(lpReportingDueDate(EMPTY_PROFILE, '2026-09-30')).toBeNull()
    expect(lpReportingDueDate({ ...EMPTY_PROFILE, lpReportDaysQuarterly: 45 }, '2026-12-31')).toBeNull()
  })
})

describe('profileFromRow', () => {
  it('drops a strategy the app does not know and a blank administrator', () => {
    expect(profileFromRow({ strategy: 'hedge', administrator: '  ', lp_report_days_quarterly: 30 }))
      .toEqual({ strategy: null, administrator: null, lpReportDaysQuarterly: 30, lpReportDaysAnnual: null, address: null })
  })
})

describe('mailing address', () => {
  const whole = { address_line1: '100 Example Street', address_line2: 'Suite 200', city: 'Springfield', region: 'IL', postal_code: '01234', country: 'us' }

  it('replaces the whole address, keeps leading zeros and writes the letterhead text with it', () => {
    expect(parseAddress(whole)).toEqual({ update: {
      address_line1: '100 Example Street', address_line2: 'Suite 200', address_city: 'Springfield', address_region: 'IL',
      address_postal_code: '01234', address_country: 'US',
      letterhead_address: '100 Example Street\nSuite 200\nSpringfield, IL 01234',
    } })
  })

  it('clears a field left out, defaults the country to US, and clears everything on null', () => {
    const partial = parseAddress({ address_line1: '1 Main St', city: 'Springfield' }) as { update: Record<string, unknown> }
    expect(partial.update).toMatchObject({ address_line2: null, address_region: null, address_postal_code: null, address_country: 'US', letterhead_address: '1 Main St\nSpringfield' })
    expect(parseAddress(null)).toEqual({ update: {
      address_line1: null, address_line2: null, address_city: null, address_region: null, address_postal_code: null, address_country: null, letterhead_address: null,
    } })
    expect(parseAddress({ address_line1: ' ', city: '' })).toEqual(parseAddress(null))
  })

  it('needs the street line, a two-letter country, known fields and the length limits', () => {
    expect(parseAddress({ city: 'Springfield' })).toHaveProperty('error')
    expect(parseAddress({ ...whole, country: 'USA' })).toHaveProperty('error')
    expect(parseAddress({ ...whole, zip: '01234' })).toHaveProperty('error')
    expect(parseAddress({ ...whole, postal_code: 'x'.repeat(21) })).toHaveProperty('error')
    expect(parseAddress('100 Example Street')).toHaveProperty('error')
  })

  it('goes through the profile patch, and reads back as an object or null', () => {
    const parsed = parseProfilePatch({ address: whole }) as { update: Record<string, unknown> }
    expect(parsed.update.address_postal_code).toBe('01234')
    expect(addressFromRow(parsed.update)).toEqual({ ...whole, country: 'US' })
    expect(profileFromRow({}).address).toBeNull()
  })

  it('prints the country only outside the US', () => {
    expect(formatAddress({ address_line1: '1 Example Road', address_line2: null, city: 'Toronto', region: 'ON', postal_code: 'M5V 1A1', country: 'CA' }))
      .toBe('1 Example Road\nToronto, ON M5V 1A1\nCA')
  })
})
