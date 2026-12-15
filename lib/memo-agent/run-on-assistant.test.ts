import { describe, expect, it, vi } from 'vitest'

// A run asked of the person's assistant stays on the assistant even when the fund has a server key:
// the worker hands it over instead of calling the server model, and its follow-ups carry the marker.

const runJobHandler = vi.fn(async () => ({ ok: true }))
vi.mock('@/lib/memo-agent/jobs/transcribe-job', () => ({ isAwaitingCallback: () => false }))
vi.mock('@/lib/memo-agent/jobs/dispatch', () => ({
  AWAITING_ASSISTANT_JOB: 'waiting',
  MODEL_JOB_KINDS: new Set<string>(['ingest']),
  runJobHandler: (...args: unknown[]) => runJobHandler(...(args as [])),
}))
vi.mock('@/lib/memo-agent/assistant-runner', () => ({ ASSISTANT_RUNNER: 'assistant' }))
vi.mock('@/lib/ai/keyless', () => ({ fundHasAIKey: async () => true }))

import { followUpPayload, requestedAssistant } from './run-on-assistant'
import { drainMemoQueue } from './worker'

function fakeAdmin(claims: unknown[]) {
  const updates: unknown[] = []
  const chain: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => void) => res({ data: null, error: null })
      return (...args: unknown[]) => {
        if (prop === 'update') updates.push(args[0])
        return chain
      }
    },
  })
  const rpc = vi.fn(async () => ({ data: claims.shift() ?? null, error: null }))
  return { admin: { rpc, from: () => chain } as any, updates }
}

describe('run on assistant', () => {
  it('reads the marker and carries it to follow-ups', () => {
    expect(requestedAssistant({ payload: { runner: 'assistant' } })).toBe(true)
    expect(requestedAssistant({ payload: {} })).toBe(false)
    expect(requestedAssistant({ payload: null })).toBe(false)
    expect(followUpPayload({ payload: { runner: 'assistant' } }, { full: true })).toEqual({ full: true, runner: 'assistant' })
    expect(followUpPayload({ payload: {} }, { full: true })).toEqual({ full: true })
  })

  it('hands an assistant job over even when the fund has a key', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    runJobHandler.mockClear()
    const { admin, updates } = fakeAdmin([
      { id: 'j1', kind: 'ingest', fund_id: 'fund-a', deal_id: 'deal-1', payload: { runner: 'assistant' } },
    ])
    await drainMemoQueue(admin, { source: 'test', fundId: 'fund-a' })
    expect(runJobHandler).not.toHaveBeenCalled()
    expect(updates).toContainEqual({ external_job_id: 'assistant', progress_message: 'waiting' })
  })

  it('runs an ordinary job on the server when the fund has a key', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    runJobHandler.mockClear()
    const { admin } = fakeAdmin([{ id: 'j2', kind: 'ingest', fund_id: 'fund-a', deal_id: 'deal-1', payload: {} }])
    await drainMemoQueue(admin, { source: 'test', fundId: 'fund-a' })
    expect(runJobHandler).toHaveBeenCalledTimes(1)
  })
})
