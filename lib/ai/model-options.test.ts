import { describe, expect, it } from 'vitest'
import { modelOptions } from './model-options'

describe('modelOptions', () => {
  it('lists the newest of each family first and drops models that cannot chat', () => {
    const { latest, others } = modelOptions('anthropic', [
      { id: 'claude-opus-9-1', name: 'Example Opus 9.1' },
      { id: 'claude-haiku-9-0', name: 'Example Haiku 9' },
      { id: 'claude-opus-9-0', name: 'Example Opus 9' },
    ])
    expect(latest.map(m => m.id)).toEqual(['claude-opus-9-1', 'claude-haiku-9-0'])
    expect(latest[0].label).toBe('Example Opus 9.1 (claude-opus-9-1)')
    expect(others.map(m => m.id)).toEqual(['claude-opus-9-0'])
  })

  it('marks retiring models and puts them after current ones', () => {
    const { latest } = modelOptions('openai', [
      { id: 'gpt-4o-mini' },
      { id: 'gpt-9' },
      { id: 'text-embedding-9-large' },
      { id: 'gpt-9-realtime' },
    ])
    expect(latest.map(m => m.id)).toEqual(['gpt-9', 'gpt-4o-mini'])
    expect(latest[1]).toMatchObject({ retires: '2027-01-14', label: 'gpt-4o-mini, retires 2027-01-14' })
  })
})
