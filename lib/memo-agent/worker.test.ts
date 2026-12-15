import { afterEach, describe, expect, it, vi } from 'vitest'

// A run started from a member's request must claim only its own fund's jobs; only the cron worker
// drains the whole queue. Before the fund-scoped function is pushed, it falls back to the global claim.

vi.mock('@/lib/memo-agent/jobs/transcribe-job', () => ({ isAwaitingCallback: () => false }))
vi.mock('@/lib/memo-agent/jobs/dispatch', () => ({
  AWAITING_ASSISTANT_JOB: 'waiting',
  MODEL_JOB_KINDS: new Set<string>(),
  runJobHandler: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@/lib/memo-agent/assistant-runner', () => ({ ASSISTANT_RUNNER: 'assistant' }))
vi.mock('@/lib/ai/keyless', () => ({ fundHasAIKey: async () => true }))

import { drainMemoQueue, isMissingFunction } from './worker'

/** A chainable stand-in for the Supabase admin client: records rpc calls and fund filters. */
function fakeAdmin(rpcResults: Record<string, Array<{ data: any; error: any }>>) {
  const rpc = vi.fn(async (name: string) => rpcResults[name]?.shift() ?? { data: null, error: null })
  const eqCalls: Array<[string, unknown]> = []
  const chain: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (res: (v: unknown) => void) => res({ data: null, error: null })
      return (...args: unknown[]) => {
        if (prop === 'eq') eqCalls.push([args[0] as string, args[1]])
        return chain
      }
    },
  })
  return { admin: { rpc, from: () => chain } as any, rpc, eqCalls }
}

const job = (id: string) => ({ id, kind: 'ingest', fund_id: 'fund-a', deal_id: 'deal-1' })

describe('drainMemoQueue', () => {
  afterEach(() => vi.restoreAllMocks())

  it('claims through the fund-scoped function when given a fund', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { admin, rpc, eqCalls } = fakeAdmin({
      memo_agent_claim_next_job_for_fund: [{ data: job('j1'), error: null }, { data: null, error: null }],
    })
    const r = await drainMemoQueue(admin, { source: 'test', fundId: 'fund-a' })
    expect(r).toEqual({ processed: 1, morePending: false })
    expect(rpc).toHaveBeenCalledWith('memo_agent_claim_next_job_for_fund', { p_fund_id: 'fund-a' })
    expect(rpc).not.toHaveBeenCalledWith('memo_agent_claim_next_job')
    // The stale-job reaper is confined to the fund too.
    expect(eqCalls).toContainEqual(['fund_id', 'fund-a'])
  })

  it('drains the whole queue without a fund (the cron worker)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { admin, rpc, eqCalls } = fakeAdmin({ memo_agent_claim_next_job: [{ data: null, error: null }] })
    await drainMemoQueue(admin, { source: 'cron' })
    expect(rpc).toHaveBeenCalledWith('memo_agent_claim_next_job')
    expect(eqCalls.find(([c]) => c === 'fund_id')).toBeUndefined()
  })

  it('falls back to the global claim, with a warning, before the migration is pushed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
    const { admin, rpc } = fakeAdmin({
      memo_agent_claim_next_job_for_fund: [missing],
      memo_agent_claim_next_job: [{ data: null, error: null }],
    })
    const r = await drainMemoQueue(admin, { source: 'test', fundId: 'fund-a' })
    expect(r.error).toBeUndefined()
    expect(rpc).toHaveBeenCalledWith('memo_agent_claim_next_job')
    expect(warn).toHaveBeenCalled()
  })

  it('stops on any other claim error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { admin } = fakeAdmin({ memo_agent_claim_next_job_for_fund: [{ data: null, error: { code: '57014', message: 'timeout' } }] })
    const r = await drainMemoQueue(admin, { source: 'test', fundId: 'fund-a' })
    expect(r.error).toBe('claim failed')
  })
})

describe('isMissingFunction', () => {
  it('recognises PostgREST and Postgres missing-function errors only', () => {
    expect(isMissingFunction({ code: 'PGRST202' })).toBe(true)
    expect(isMissingFunction({ code: '42883' })).toBe(true)
    expect(isMissingFunction({ code: '57014', message: 'timeout' })).toBe(false)
    expect(isMissingFunction(null)).toBe(false)
  })
})
