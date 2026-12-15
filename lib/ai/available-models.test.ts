import { beforeEach, describe, expect, it, vi } from 'vitest'
import { availableModelIds, clearAvailableModelCache } from './available-models'

const provider = (list: () => Promise<{ id: string; name: string }[]>) => ({ listModels: vi.fn(list) }) as any

describe('availableModelIds', () => {
  beforeEach(() => clearAvailableModelCache())

  it('reads the list once an hour per key', async () => {
    const p = provider(async () => [{ id: 'model-a', name: 'A' }])
    expect(await availableModelIds(p, 'fund-a:anthropic', 0)).toEqual(['model-a'])
    expect(await availableModelIds(p, 'fund-a:anthropic', 59 * 60_000)).toEqual(['model-a'])
    expect(p.listModels).toHaveBeenCalledTimes(1)
    await availableModelIds(p, 'fund-a:anthropic', 61 * 60_000)
    expect(p.listModels).toHaveBeenCalledTimes(2)
  })

  it('gives [] when the list cannot be read, and tries again next time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const p = provider(async () => { throw new Error('offline') })
    expect(await availableModelIds(p, 'fund-a:anthropic', 0)).toEqual([])
    await availableModelIds(p, 'fund-a:anthropic', 1)
    expect(p.listModels).toHaveBeenCalledTimes(2)
  })
})
