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
  it('with no live list, every tier is the fund\'s chosen model: no built-in fast/strong ids', () => {
    for (const p of ['anthropic', 'openai', 'openrouter']) {
      expect(modelForTier('fast', p, 'chosen')).toBe('chosen')
      expect(modelForTier('strong', p, 'chosen')).toBe('chosen')
    }
    expect(recommendedModel('draft_review', 'anthropic', 'chosen')).toBe('chosen')
  })
})

describe('tiers from the live model list', () => {
  // Invented ids in the providers' shapes; only family and version matter.
  const anthropic = ['claude-opus-9-1', 'claude-sonnet-9-1', 'claude-sonnet-8', 'claude-haiku-9', 'claude-haiku-8-5']

  it('picks the newest Haiku for fast and the newest Sonnet for balanced under an Opus fund model', () => {
    expect(modelForTier('fast', 'anthropic', 'claude-opus-9-1', anthropic)).toBe('claude-haiku-9')
    expect(modelForTier('balanced', 'anthropic', 'claude-opus-9-1', anthropic)).toBe('claude-sonnet-9-1')
    expect(modelForTier('strong', 'anthropic', 'claude-opus-9-1', anthropic)).toBe('claude-opus-9-1')
    expect(recommendedModel('ingest', 'anthropic', 'claude-opus-9-1', anthropic)).toBe('claude-haiku-9')
    expect(recommendedModel('draft_review', 'anthropic', 'claude-opus-9-1', anthropic)).toBe('claude-opus-9-1')
  })

  it('never moves up from the fund model', () => {
    expect(modelForTier('balanced', 'anthropic', 'claude-sonnet-8', anthropic)).toBe('claude-sonnet-8')
    expect(modelForTier('fast', 'anthropic', 'claude-sonnet-8', anthropic)).toBe('claude-haiku-9')
    expect(modelForTier('fast', 'anthropic', 'claude-haiku-8-5', anthropic)).toBe('claude-haiku-8-5')
    expect(modelForTier('fast', 'anthropic', 'claude-newfamily-1', anthropic)).toBe('claude-haiku-9')
  })

  it('keeps the fund model when the family is missing from the list', () => {
    expect(modelForTier('fast', 'anthropic', 'claude-opus-9-1', ['claude-opus-9-1'])).toBe('claude-opus-9-1')
  })

  it('skips a model with an announced retirement', () => {
    expect(modelForTier('fast', 'openai', 'gpt-4.1', ['gpt-4.1', 'gpt-4.1-mini'])).toBe('gpt-4.1')
    expect(modelForTier('fast', 'openai', 'gpt-9', ['gpt-9', 'gpt-9-mini', 'gpt-8-mini'])).toBe('gpt-9-mini')
    expect(modelForTier('balanced', 'openai', 'gpt-9', ['gpt-9', 'gpt-9-mini'])).toBe('gpt-9')
  })

  it('leaves OpenRouter on the fund model', () => {
    expect(modelForTier('fast', 'openrouter', 'vendor/model-large', ['vendor/model-small'])).toBe('vendor/model-large')
  })
})
