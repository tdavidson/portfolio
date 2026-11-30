// Turn a provider's raw model list into a short, choosable one: chat models only, the newest of
// each family first ("Latest"), the rest after, and models with an announced retirement marked.
// No model ids are written here, so the list stays current as providers release and retire
// models. Pure, no SDK imports: the Settings picker, onboarding and setup_status share it.

import { latestPerFamily } from './model-families'
import { retirementDate, type ModelProvider } from './model-choice'

export interface ModelOption {
  id: string
  /** What to show: the provider's display name, with the id and any retirement date. */
  label: string
  retires: string | null
}

export interface ModelOptions {
  /** The newest model of each family, newest first. Pick from here. */
  latest: ModelOption[]
  /** Everything else that can chat: older versions and dated snapshots. */
  others: ModelOption[]
}

/** Models a provider lists that don't answer chat: embeddings, speech, images, moderation… */
const NOT_CHAT = /embed|whisper|tts|transcribe|audio|realtime|dall-e|image|moderation|search|computer-use|davinci|babbage|codex|instruct/i

export function modelOptions(provider: ModelProvider, models: { id: string; name?: string }[]): ModelOptions {
  const chat = models.filter(m => !NOT_CHAT.test(m.id))
  const option = (m: { id: string; name?: string }): ModelOption => {
    const retires = retirementDate(provider, m.id)
    const name = m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id
    return { id: m.id, label: retires ? `${name}, retires ${retires}` : name, retires }
  }
  // Current models before retiring ones, so the first choice offered is one that will keep working.
  const latestModels = latestPerFamily(chat)
  const latestIds = new Set(latestModels.map(m => m.id))
  const latest = latestModels.map(option).sort((a, b) => Number(!!a.retires) - Number(!!b.retires))
  return { latest, others: chat.filter(m => !latestIds.has(m.id)).map(option) }
}
