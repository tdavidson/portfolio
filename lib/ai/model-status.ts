// What a fund's AI model setting looks like right now: the provider in use, the model chosen for
// it, and what is wrong with it (none chosen, no longer offered, retired or retiring). Read by
// setup_status over MCP, the /setup health page and Settings, so they say the same thing.

import { createProviderFromKey } from '@/lib/ai'
import { modelProblem, type ModelProblem, type ModelProvider } from '@/lib/ai/model-choice'
import { modelOptions } from '@/lib/ai/model-options'
import { defaultAIProviderFrom, getClaudeApiKey, getOpenAIApiKey } from '@/lib/pipeline/processEmail'
import { hasCredential } from '@/lib/credentials/env'

const MODEL_COLUMN: Record<ModelProvider, string> = {
  anthropic: 'claude_model',
  openai: 'openai_model',
  openrouter: 'openrouter_model',
}

export interface FundModelStatus {
  provider: ModelProvider
  model: string | null
  problem: ModelProblem | null
  /**
   * When something needs fixing and the provider's list could be read: the newest model of each
   * family, newest first and retiring ones last, to offer the person. Set one with
   * update_fund_connections.
   */
  choices?: string[]
}

type Supabase = Parameters<typeof getClaudeApiKey>[0]

/** The provider's live model ids, or null when they can't be fetched (no key, a timeout, OpenRouter). */
async function offeredModels(admin: Supabase, fundId: string, provider: ModelProvider): Promise<{ id: string; name?: string }[] | null> {
  if (provider === 'openrouter') return null
  try {
    const key = provider === 'openai' ? await getOpenAIApiKey(admin, fundId) : await getClaudeApiKey(admin, fundId)
    const list = await Promise.race([
      createProviderFromKey(key, provider).listModels(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
    ])
    return list
  } catch {
    return null
  }
}

/**
 * The model status of the fund's AI provider. Null when the fund has no AI key at all (it runs
 * through the person's own assistant, so no model is needed). `live` also checks the provider's
 * model list, which costs one API call.
 */
export async function fundModelStatus(
  admin: Supabase,
  fundId: string,
  settings: Record<string, any> | null | undefined,
  { live = false, today = new Date().toISOString().slice(0, 10) }: { live?: boolean; today?: string } = {},
): Promise<FundModelStatus | null> {
  const provider = defaultAIProviderFrom(settings)
  if (!hasCredential(settings as any, provider)) return null
  const model = (settings?.[MODEL_COLUMN[provider]] as string | null | undefined)?.trim() || null
  const offered = live ? await offeredModels(admin, fundId, provider) : null
  const problem = modelProblem(provider, model, offered?.map(m => m.id) ?? null, today)
  const choices = problem && offered ? modelOptions(provider, offered).latest.map(m => m.id) : undefined
  return { provider, model, problem, ...(choices?.length ? { choices } : {}) }
}
