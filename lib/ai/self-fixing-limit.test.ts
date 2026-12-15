import { describe, it, expect } from 'vitest'
import { withSelfFixingLimit, sizedLimit, estimateInputTokens, outputCeiling } from './self-fixing-limit'
import type { AIProvider, AIResult, CreateMessageParams } from './types'

function fakeProvider(answer: (p: CreateMessageParams) => AIResult | Error) {
  const calls: number[] = []
  const provider = {
    createMessage: async (p: CreateMessageParams) => {
      calls.push(p.maxTokens)
      const r = answer(p)
      if (r instanceof Error) throw r
      return r
    },
    createChat: async () => ({ text: 'chat', usage: { inputTokens: 0, outputTokens: 0 }, truncated: false }),
    testConnection: async () => {},
    listModels: async () => [],
  } as AIProvider
  return { provider, calls }
}

const result = (truncated: boolean, out = 100): AIResult => ({ text: '{}', usage: { inputTokens: 10, outputTokens: out }, truncated })

describe('sizedLimit', () => {
  it('keeps the base for a small input', () => {
    expect(sizedLimit(20_000, 1_000, 64_000)).toBe(20_480)
  })
  it('grows with the input, up to double the base', () => {
    expect(sizedLimit(20_000, 1_000_000, 64_000)).toBe(40_960)
  })
  it('never exceeds the ceiling or drops below the base', () => {
    expect(sizedLimit(20_000, 1_000_000, 16_384)).toBe(20_000)
    expect(sizedLimit(60_000, 1_000_000, 64_000)).toBe(64_000)
  })
})

describe('estimateInputTokens', () => {
  it('counts text and decoded base64', () => {
    expect(estimateInputTokens('a'.repeat(400), 'b'.repeat(400))).toBe(200)
    expect(estimateInputTokens([{ type: 'document', mediaType: 'application/pdf', data: 'x'.repeat(4000) }])).toBe(750)
  })
})

describe('withSelfFixingLimit', () => {
  it('returns a complete answer from the first call', async () => {
    const { provider, calls } = fakeProvider(() => result(false))
    const wrapped = withSelfFixingLimit(provider, { providerType: 'anthropic' })
    const r = await wrapped.createMessage({ model: 'm', maxTokens: 8192, content: 'hi' })
    expect(r.truncated).toBe(false)
    expect(calls).toEqual([8192])
  })

  it('doubles the limit until the answer fits, summing usage', async () => {
    const { provider, calls } = fakeProvider(p => result(p.maxTokens < 30_000, p.maxTokens))
    const wrapped = withSelfFixingLimit(provider, { providerType: 'anthropic' })
    const r = await wrapped.createMessage({ model: 'm', maxTokens: 8192, content: 'hi' })
    expect(calls).toEqual([8192, 16_384, 32_768])
    expect(r.truncated).toBe(false)
    expect(r.usage.outputTokens).toBe(8192 + 16_384 + 32_768)
    expect(r.usage.inputTokens).toBe(30)
  })

  it('stops at the provider ceiling and returns the cut-off answer', async () => {
    const { provider, calls } = fakeProvider(p => result(true, p.maxTokens))
    const wrapped = withSelfFixingLimit(provider, { providerType: 'openrouter' })
    const r = await wrapped.createMessage({ model: 'm', maxTokens: 8192, content: 'hi' })
    expect(calls).toEqual([8192, outputCeiling('openrouter')])
    expect(r.truncated).toBe(true)
  })

  it('keeps the cut-off answer when a retry errors', async () => {
    const { provider, calls } = fakeProvider(p => (p.maxTokens > 8192 ? new Error('max_tokens too large') : result(true)))
    const wrapped = withSelfFixingLimit(provider, { providerType: 'anthropic' })
    const r = await wrapped.createMessage({ model: 'm', maxTokens: 8192, content: 'hi' })
    expect(calls).toEqual([8192, 16_384])
    expect(r.truncated).toBe(true)
    expect(r.text).toBe('{}')
  })

  it('does not retry when the job is out of time', async () => {
    let t = 0
    const { provider, calls } = fakeProvider(() => { t += 90_000; return result(true) })
    const wrapped = withSelfFixingLimit(provider, { providerType: 'anthropic', now: () => t })
    await wrapped.createMessage({ model: 'm', maxTokens: 8192, content: 'hi' })
    expect(calls).toEqual([8192])
  })

  it('passes other methods through', async () => {
    const { provider } = fakeProvider(() => result(false))
    const wrapped = withSelfFixingLimit(provider, { providerType: 'anthropic' })
    expect((await wrapped.createChat({ model: 'm', maxTokens: 1, messages: [] })).text).toBe('chat')
  })
})
