import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// "Start now" runs the worker from a member's request. It must refuse before the job is stuck and
// while a run is already working on the fund, and it must run only the caller's fund's jobs.

const after = vi.fn()
const runInProcess = vi.fn()
let tables: Record<string, Array<Record<string, unknown> | null>> = {}

vi.mock('next/server', async () => {
  const actual = await vi.importActual<typeof import('next/server')>('next/server')
  return { ...actual, after: (cb: () => unknown) => after(cb) }
})
vi.mock('@/lib/memo-agent/start', () => ({ runInProcess: (...a: unknown[]) => runInProcess(...a) }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) } }),
}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    // Each from() answers the next queued row for that table, whatever the filters.
    from: (table: string) => {
      const chain: any = new Proxy({}, {
        get: (_t, prop) => prop === 'maybeSingle'
          ? async () => ({ data: (tables[table] ?? []).shift() ?? null, error: null })
          : () => chain,
      })
      return chain
    },
  }),
}))

import { POST } from './route'

const call = () => POST(new Request('https://app.fund.example/x', { method: 'POST' }) as any, { params: Promise.resolve({ id: 'deal-1' }) })
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

describe('POST /api/diligence/[id]/agent/start', () => {
  beforeEach(() => { after.mockReset(); runInProcess.mockReset() })
  afterEach(() => { tables = {} })

  it('runs the worker for the caller\'s fund only, after the response', async () => {
    tables = {
      fund_members: [{ fund_id: 'fund-a' }],
      memo_agent_jobs: [{ id: 'job-1', status: 'pending', started_at: null, enqueued_at: minsAgo(5) }, null],
    }
    const res = await call()
    expect(res.status).toBe(202)
    expect(after).toHaveBeenCalledTimes(1)
    await after.mock.calls[0][0]()
    expect(runInProcess).toHaveBeenCalledWith('start-now', 'fund-a')
  })

  it('refuses a job queued moments ago', async () => {
    tables = {
      fund_members: [{ fund_id: 'fund-a' }],
      memo_agent_jobs: [{ id: 'job-1', status: 'pending', started_at: null, enqueued_at: minsAgo(0.1) }],
    }
    expect((await call()).status).toBe(409)
    expect(after).not.toHaveBeenCalled()
  })

  it('refuses while a run is already working on the fund', async () => {
    tables = {
      fund_members: [{ fund_id: 'fund-a' }],
      memo_agent_jobs: [{ id: 'job-1', status: 'pending', started_at: null, enqueued_at: minsAgo(5) }, { id: 'job-0' }],
    }
    expect((await call()).status).toBe(409)
    expect(after).not.toHaveBeenCalled()
  })

  it('refuses when nothing is queued on the deal', async () => {
    tables = { fund_members: [{ fund_id: 'fund-a' }], memo_agent_jobs: [null] }
    expect((await call()).status).toBe(409)
  })
})
