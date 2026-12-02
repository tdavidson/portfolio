import { describe, it, expect } from 'vitest'
import { adminConsentUrl, authorizeUrl, normalizeTenant, tokenErrorMessage } from './oauth'

describe('Microsoft OAuth helpers', () => {
  it('defaults the tenant to work and school accounts and refuses odd values', () => {
    expect(normalizeTenant('')).toBe('organizations')
    expect(normalizeTenant('Fund.Example')).toBe('fund.example')
    expect(normalizeTenant('evil/../x')).toBe('organizations')
    expect(authorizeUrl('')).toBe('https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize')
  })

  it('admin consent goes to the pinned tenant, or organizations for common', () => {
    expect(adminConsentUrl('cid', 'common', 'https://app.example/cb')).toBe(
      'https://login.microsoftonline.com/organizations/adminconsent?client_id=cid&redirect_uri=https%3A%2F%2Fapp.example%2Fcb')
    expect(adminConsentUrl('cid', 'fund.example', 'https://app.example/cb')).toContain('/fund.example/adminconsent')
  })

  it('turns token errors into something an admin can act on', () => {
    expect(tokenErrorMessage('{"error":"invalid_grant","error_description":"AADSTS70008: expired"}')).toMatch(/reconnect Outlook/)
    expect(tokenErrorMessage('{"error":"invalid_client","error_description":"AADSTS7000215: Invalid client secret"}')).toMatch(/client secret/)
    expect(tokenErrorMessage('{"error":"invalid_grant","error_description":"AADSTS65001: consent"}')).toMatch(/reconnect|approve/)
    expect(tokenErrorMessage('not json')).toBe('Microsoft sign-in failed: not json')
  })
})
