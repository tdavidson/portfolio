import { describe, expect, it } from 'vitest'
import { evaluateApplicability, type ComplianceProfile } from './applicability'

const profile = (registration_status: string | null): ComplianceProfile => ({
  registration_status, aum_range: null, fund_structure: null, fundraising_status: null,
  reg_d_exemption: null, investor_state_count: null, california_nexus: null, public_equity: null,
  cftc_activity: null, access_person_count: null, has_foreign_entities: null, has_foreign_investors: null,
})

describe('iard-renewal applicability', () => {
  it('applies to RIAs and ERAs, which both hold an IARD account', () => {
    expect(evaluateApplicability('iard-renewal', profile('ria')).result).toBe('applies')
    expect(evaluateApplicability('iard-renewal', profile('era')).result).toBe('applies')
  })

  it('dismisses an unregistered firm and asks when registration is unknown', () => {
    expect(evaluateApplicability('iard-renewal', profile('not_registered')).result).toBe('not_applicable')
    expect(evaluateApplicability('iard-renewal', profile(null)).result).toBe('needs_review')
  })
})
