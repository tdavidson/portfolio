'use client'

import { modelOptions } from '@/lib/ai/model-options'
import type { ModelProvider } from '@/lib/ai/model-choice'

/**
 * One dropdown for choosing a provider's model: the newest of each family first, everything else
 * under "All models", and retiring models marked. There is no default model, so it starts on
 * "Choose a model" until one is picked. A saved model the provider no longer lists still shows,
 * so the person can see what they are on.
 */
export function ModelPicker({ provider, models, value, onChange, disabled, id }: {
  provider: ModelProvider
  models: { id: string; name?: string }[]
  value: string
  onChange: (modelId: string) => void
  disabled?: boolean
  id?: string
}) {
  const { latest, others } = modelOptions(provider, models)
  const listed = latest.some(m => m.id === value) || others.some(m => m.id === value)
  return (
    <select
      id={id}
      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      value={value}
      onChange={e => onChange(e.target.value)}
      disabled={disabled}
    >
      {!value && <option value="" disabled>Choose a model</option>}
      {value && !listed && <option value={value}>{value}</option>}
      {latest.length > 0 && (
        <optgroup label="Latest">
          {latest.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </optgroup>
      )}
      {others.length > 0 && (
        <optgroup label="All models">
          {others.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </optgroup>
      )}
    </select>
  )
}
