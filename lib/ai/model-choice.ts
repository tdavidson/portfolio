// Which model a fund runs is the fund's own choice. There is no built-in default: a hard-coded
// model id goes stale when the provider retires it, and every fund still on it breaks on the same
// day. So a provider with no saved model stops with a clear "choose a model" error instead of
// quietly calling a model nobody picked, and setup_status, /setup and Settings say what is wrong.

export type ModelProvider = 'anthropic' | 'openai' | 'openrouter'

const PROVIDER_NAME: Record<ModelProvider, string> = {
  anthropic: 'Claude',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
}

/** Thrown when a fund's AI provider has no model chosen. The message is shown to the person. */
export class ModelNotChosenError extends Error {
  readonly provider: ModelProvider
  constructor(provider: ModelProvider) {
    super(`No ${PROVIDER_NAME[provider]} model is chosen for this fund. Choose one in Settings → AI providers.`)
    this.name = 'ModelNotChosenError'
    this.provider = provider
  }
}

/** The saved model, or throws ModelNotChosenError when none is saved. */
export function requireModel(provider: ModelProvider, saved: string | null | undefined): string {
  const model = saved?.trim()
  if (!model) throw new ModelNotChosenError(provider)
  return model
}

/**
 * Models the provider has announced it will retire, with the date its API stops serving them.
 * Only announcements with a published date go here. Ids match exactly or with a dated snapshot
 * suffix (`gpt-4o-2024-08-06`). A model that is already gone is caught by the live model list
 * (`modelProblem`'s `offered`), so this list only needs the ones still working.
 */
export const RETIRING_MODELS: { provider: ModelProvider; ids: string[]; retires: string; source: string }[] = [
  {
    provider: 'openai',
    ids: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini'],
    retires: '2027-01-14',
    source: 'https://developers.openai.com/api/docs/deprecations',
  },
]

const SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/

/** The retirement date for a model, or null when none is announced. */
export function retirementDate(provider: ModelProvider, model: string): string | null {
  const base = model.replace(SNAPSHOT, '')
  // OpenRouter ids carry the upstream provider: `openai/gpt-4o`.
  const [upstream, rest] = provider === 'openrouter' && base.includes('/') ? base.split('/', 2) : [provider, base]
  for (const entry of RETIRING_MODELS) {
    if (entry.provider === upstream && entry.ids.includes(rest)) return entry.retires
  }
  return null
}

export type ModelProblem =
  | { kind: 'not_chosen'; message: string }
  | { kind: 'not_offered'; message: string }
  | { kind: 'retiring'; retires: string; message: string }
  | { kind: 'retired'; retires: string; message: string }

/**
 * What is wrong with a provider's saved model, or null when nothing is. `offered` is the
 * provider's live model list when it could be fetched; pass null to skip that check.
 * `today` is YYYY-MM-DD.
 */
export function modelProblem(
  provider: ModelProvider,
  saved: string | null | undefined,
  offered: string[] | null,
  today: string,
): ModelProblem | null {
  const name = PROVIDER_NAME[provider]
  const model = saved?.trim()
  if (!model) return { kind: 'not_chosen', message: `No ${name} model is chosen. AI features stop until one is picked in Settings → AI providers.` }
  const retires = retirementDate(provider, model)
  if (retires && retires <= today) {
    return { kind: 'retired', retires, message: `${model} was retired by ${name} on ${retires}. Choose another model in Settings → AI providers.` }
  }
  if (offered && offered.length > 0 && !offered.includes(model)) {
    return { kind: 'not_offered', message: `${model} is not in ${name}'s model list for this key. Choose another model in Settings → AI providers.` }
  }
  if (retires) {
    return { kind: 'retiring', retires, message: `${name} retires ${model} on ${retires}. Choose another model in Settings → AI providers before then.` }
  }
  return null
}
