import { describe, expect, it } from 'vitest'
import { ModelNotChosenError, modelProblem, requireModel, retirementDate } from './model-choice'
import { modelForTier, recommendedModel } from './recommended'

describe('requireModel', () => {
  it('returns the saved model', () => {
    expect(requireModel('anthropic', ' example-model-1 ')).toBe('example-model-1')
  })
  it('throws a "choose a model" error when none is saved, instead of falling back to a built-in id', () => {
    expect(() => requireModel('openai', null)).toThrow(ModelNotChosenError)
    expect(() => requireModel('openai', '  ')).toThrow(/Choose one in Settings/)
  })
})

describe('retirementDate', () => {
  it('matches announced ids, dated snapshots and OpenRouter upstream ids', () => {
    expect(retirementDate('openai', 'gpt-4o')).toBe('2027-01-14')
    expect(retirementDate('openai', 'gpt-4o-2024-08-06')).toBe('2027-01-14')
    expect(retirementDate('openrouter', 'openai/gpt-4.1')).toBe('2027-01-14')
  })
  it('does not match lookalikes or other providers', () => {
    expect(retirementDate('openai', 'gpt-4o-audio-preview')).toBeNull()
    expect(retirementDate('anthropic', 'gpt-4o')).toBeNull()
  })
})

describe('modelProblem', () => {
  const today = '2026-12-01'
  it('flags no model chosen', () => {
    expect(modelProblem('anthropic', '', null, today)?.kind).toBe('not_chosen')
  })
  it('flags a model the provider no longer lists for the key', () => {
    expect(modelProblem('anthropic', 'example-old', ['example-new'], today)?.kind).toBe('not_offered')
  })
  it('skips the list check when the list could not be fetched', () => {
    expect(modelProblem('anthropic', 'example-old', null, today)).toBeNull()
  })
  it('warns before a retirement and errors after it', () => {
    expect(modelProblem('openai', 'gpt-4o', ['gpt-4o'], today)).toMatchObject({ kind: 'retiring', retires: '2027-01-14' })
    expect(modelProblem('openai', 'gpt-4o', null, '2027-01-14')?.kind).toBe('retired')
  })
})

describe('tiers', () => {
  it('every tier is the fund\'s chosen model: no built-in fast/strong ids', () => {
    for (const p of ['anthropic', 'openai', 'openrouter']) {
      expect(modelForTier('fast', p, 'chosen')).toBe('chosen')
      expect(modelForTier('strong', p, 'chosen')).toBe('chosen')
    }
    expect(recommendedModel('draft_review', 'anthropic', 'chosen')).toBe('chosen')
  })
})
