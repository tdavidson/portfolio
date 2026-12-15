import type { AIProvider } from './types'

// The provider's live model list, for picking a model per tier (lib/ai/recommended.ts). Read once
// an hour per fund and provider; a failed read gives [] (every tier then uses the fund's model)
// and is retried on the next call.

const TTL_MS = 60 * 60 * 1000
const cache = new Map<string, { at: number; ids: string[] }>()

export async function availableModelIds(provider: AIProvider, cacheKey: string, now = Date.now()): Promise<string[]> {
  const hit = cache.get(cacheKey)
  if (hit && now - hit.at < TTL_MS) return hit.ids
  try {
    const ids = (await provider.listModels()).map(m => m.id)
    cache.set(cacheKey, { at: now, ids })
    return ids
  } catch (err) {
    console.warn('[ai] could not list models; using the fund model for every step:', err instanceof Error ? err.message : err)
    return []
  }
}

/** Tests only. */
export function clearAvailableModelCache(): void {
  cache.clear()
}
