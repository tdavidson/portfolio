import type { AIProvider, AIResult, CreateMessageParams, MessageContent, TokenUsage } from './types'

/**
 * Output-token limits that size themselves and recover from a cut-off answer.
 *
 * A caller's maxTokens is a starting point, not a ceiling:
 *  1. It grows with the input, because a long document yields more findings.
 *  2. When an answer still stops at the limit, the call is repeated with
 *     double the limit, up to the model's output maximum, while the job has
 *     time left. A retry that errors keeps the cut-off answer, so the caller's
 *     own salvage path still runs.
 *
 * Usage from every attempt is summed, so spend logging sees what was paid.
 */

/** Highest output limit to grow to, per provider. Conservative: a retry past a model's real limit errors and falls back. */
export function outputCeiling(providerType: string): number {
  if (providerType === 'anthropic') return 64_000
  if (providerType === 'openai') return 32_768
  return 16_384
}

/** Rough input size in tokens: about 4 characters a token, base64 counted at its decoded size. */
export function estimateInputTokens(content: MessageContent, system?: string): number {
  let chars = system?.length ?? 0
  if (typeof content === 'string') chars += content.length
  else {
    for (const block of content) {
      if (block.type === 'text') chars += block.text.length
      else chars += Math.floor(block.data.length * 0.75)
    }
  }
  return Math.ceil(chars / 4)
}

/**
 * Starting limit for a call: the caller's limit plus a tenth of the input's
 * size, never more than double the caller's limit or the ceiling. Rounded up
 * to a multiple of 1024.
 */
export function sizedLimit(base: number, inputTokens: number, ceiling: number): number {
  const grown = base + Math.min(base, Math.floor(inputTokens / 10))
  const rounded = Math.ceil(grown / 1024) * 1024
  return Math.max(base, Math.min(rounded, ceiling))
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0) || undefined,
    cacheCreationTokens: (a.cacheCreationTokens ?? 0) + (b.cacheCreationTokens ?? 0) || undefined,
  }
}

export interface SelfFixingOptions {
  providerType: string
  /** Retries are only started while the job is younger than this. Default 200s, inside Vercel's 300s limit. */
  windowMs?: number
  /** Clock, for tests. */
  now?: () => number
}

/** Wrap a provider so createMessage sizes its limit and retries a cut-off answer. Other methods pass through. */
export function withSelfFixingLimit(provider: AIProvider, opts: SelfFixingOptions): AIProvider {
  const now = opts.now ?? Date.now
  const windowMs = opts.windowMs ?? 200_000
  const ceiling = outputCeiling(opts.providerType)
  const createdAt = now()

  const createMessage = async (params: CreateMessageParams): Promise<AIResult> => {
    let limit = sizedLimit(params.maxTokens, estimateInputTokens(params.content, params.system), ceiling)
    let started = now()
    let result = await provider.createMessage({ ...params, maxTokens: limit })
    let usage = result.usage

    while (result.truncated) {
      const next = Math.min(limit * 2, ceiling)
      if (next <= limit) break
      // A bigger answer takes longer: only retry if about twice the last call still fits in the window.
      const lastDuration = now() - started
      if (now() - createdAt + 2 * lastDuration > windowMs) break
      if (params.signal?.aborted) break
      limit = next
      started = now()
      try {
        const retry = await provider.createMessage({ ...params, maxTokens: limit })
        usage = addUsage(usage, retry.usage)
        result = retry
      } catch {
        break
      }
    }
    return { ...result, usage }
  }

  return new Proxy(provider, {
    get(target, prop, receiver) {
      if (prop === 'createMessage') return createMessage
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
