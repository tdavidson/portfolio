// Per-stage / per-feature model tiers: structured high-volume work is "fast",
// judgement and prose "balanced", the final quality pass "strong".
//
// A tier resolves against the provider's LIVE model list, by family, never by
// a built-in model id: a hard-coded id goes stale when the provider retires it,
// and every fund still on it breaks the same day (lib/ai/model-choice.ts).
//
//   Anthropic: fast → the newest Haiku, balanced → the newest Sonnet,
//              strong → the fund's chosen model.
//   OpenAI:    fast → the newest "-mini" of the fund model's family; else the
//              fund's chosen model.
//
// A tier never moves UP from the fund's chosen model (a fund on Sonnet keeps
// Sonnet for "strong" and gets Haiku only for "fast"), a model with an
// announced retirement is never picked, and with no list (it couldn't be read,
// or the browser hasn't loaded it yet) every tier is the fund's chosen model.
// A per-stage choice in Settings → Memo agent overrides the tier.

import { compareVersions, parseModelId } from './model-families'
import { retirementDate, type ModelProvider } from './model-choice'

export type ModelTier = 'fast' | 'balanced' | 'strong'

// Stage keys (memo-agent) + feature keys (deals/portfolio) → recommended tier.
export const RECOMMENDED_TIER: Record<string, ModelTier> = {
  // memo-agent stages
  ingest: 'fast',
  ingest_synthesis: 'fast',
  checklist_assessment: 'fast',
  research: 'balanced',
  qa: 'balanced',
  draft: 'balanced',
  draft_review: 'strong',
  score: 'balanced',
  // standalone features
  deal_classify: 'fast',
  deal_analysis: 'balanced',
  portfolio: 'balanced',
}

/** Anthropic families by capability (and price). Unknown families rank highest, so nothing moves up to them. */
const ANTHROPIC_RANK: Record<string, number> = { haiku: 1, sonnet: 2, opus: 3, fable: 4, mythos: 4 }
const ANTHROPIC_TIER_FAMILY: Partial<Record<ModelTier, string>> = { fast: 'haiku', balanced: 'sonnet' }

const rankOf = (family: string) => ANTHROPIC_RANK[family] ?? Number.POSITIVE_INFINITY

/** The newest model of `family` in `available` that has no announced retirement. */
function newestOfFamily(provider: ModelProvider, family: string, available: string[]): string | null {
  let best: { id: string; version: number[] } | null = null
  for (const id of available) {
    const parsed = parseModelId(id)
    if (parsed.family !== family || retirementDate(provider, id)) continue
    if (!best || compareVersions(parsed.version, best.version) > 0) best = { id, version: parsed.version }
  }
  return best?.id ?? null
}

/** The model for a tier, picked from the provider's live list (see the top of this file). */
export function modelForTier(tier: ModelTier, providerType: string, fundDefaultModel: string, available?: string[]): string {
  if (!available?.length || !fundDefaultModel || tier === 'strong') return fundDefaultModel
  const fundFamily = parseModelId(fundDefaultModel).family

  if (providerType === 'anthropic') {
    const family = ANTHROPIC_TIER_FAMILY[tier]
    if (!family || rankOf(family) >= rankOf(fundFamily)) return fundDefaultModel
    return newestOfFamily('anthropic', family, available) ?? fundDefaultModel
  }
  if (providerType === 'openai' && tier === 'fast' && !fundFamily.endsWith('-mini')) {
    return newestOfFamily('openai', `${fundFamily}-mini`, available) ?? fundDefaultModel
  }
  return fundDefaultModel
}

/** Recommended model for a specific stage/feature key. `available`: the provider's live model ids. */
export function recommendedModel(key: string, providerType: string, fundDefaultModel: string, available?: string[]): string {
  return modelForTier(RECOMMENDED_TIER[key] ?? 'balanced', providerType, fundDefaultModel, available)
}
