import { describe, it, expect } from 'vitest'
import { entityIssueLink } from './status-admin-review'

describe('entityIssueLink', () => {
  const origin = 'https://app.example'
  it('points an entity page at that entity', () => {
    expect(entityIssueLink('/funds/journal', 'v1', origin)).toBe('https://app.example/funds/v1/journal')
    expect(entityIssueLink('/funds/status#book-investments', 'v1', origin)).toBe('https://app.example/funds/v1/status#book-investments')
  })
  it('keeps links outside the entity as they are', () => {
    expect(entityIssueLink('/investments', 'v1', origin)).toBe('https://app.example/investments')
    expect(entityIssueLink('/companies/c1?entity=Fund%20I', 'v1', origin)).toBe('https://app.example/companies/c1?entity=Fund%20I')
  })
  it('leaves an entity link unchanged without a vehicle id, and none without an href', () => {
    expect(entityIssueLink('/funds/journal', null, origin)).toBe('https://app.example/funds/journal')
    expect(entityIssueLink(undefined, 'v1', origin)).toBeNull()
  })
})
