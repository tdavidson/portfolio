// Per-stage / per-feature model tiers: structured high-volume work is "fast",
// judgement and prose "balanced", the final quality pass "strong".
//
// Every tier resolves to the fund's chosen model. There are no built-in model
// ids: a hard-coded id goes stale when the provider retires it, and every fund
// still on it breaks the same day (lib/ai/model-choice.ts). A fund that wants a
// cheaper model for ingestion or a stronger one for draft review picks it per
// stage in Settings → Memo agent, which overrides the tier.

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

/** The model for a tier: always the fund's chosen model (see above). */
export function modelForTier(_tier: ModelTier, _providerType: string, fundDefaultModel: string): string {
  return fundDefaultModel
}

/** Recommended model for a specific stage/feature key. */
export function recommendedModel(key: string, providerType: string, fundDefaultModel: string): string {
  return modelForTier(RECOMMENDED_TIER[key] ?? 'balanced', providerType, fundDefaultModel)
}
