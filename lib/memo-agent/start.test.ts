import { afterEach, describe, expect, it, vi } from 'vitest'

// startMemoWorker runs the worker in-process after the response when it is inside a request, and
// falls back to the network kick only outside one.

const after = vi.fn()
const kickWorker = vi.fn(async () => {})
const drainMemoQueue = vi.fn()

vi.mock('next/server', () => ({ after: (cb: () => unknown) => after(cb) }))
vi.mock('./kick', () => ({ kickWorker: () => kickWorker() }))
vi.mock('./worker', () => ({ drainMemoQueue: (...a: unknown[]) => drainMemoQueue(...a) }))
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({}) }))

import { runInProcess, startMemoWorker } from './start'

describe('startMemoWorker', () => {
  afterEach(() => vi.clearAllMocks())

  it('schedules an in-process drain after the response, with no kick', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await startMemoWorker('enqueue', 'fund-a')
    expect(after).toHaveBeenCalledTimes(1)
    expect(kickWorker).not.toHaveBeenCalled()
  })

  it('falls back to the kick outside a request', async () => {
    after.mockImplementationOnce(() => { throw new Error('`after` was called outside a request scope') })
    await startMemoWorker('script', 'fund-a')
    expect(kickWorker).toHaveBeenCalledTimes(1)
  })
})

describe('runInProcess', () => {
  afterEach(() => vi.clearAllMocks())

  it('kicks a fresh run only when jobs are left over', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    drainMemoQueue.mockResolvedValueOnce({ processed: 2, morePending: false })
    await runInProcess('enqueue', 'fund-a')
    expect(kickWorker).not.toHaveBeenCalled()
    expect(drainMemoQueue).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ fundId: 'fund-a' }))

    drainMemoQueue.mockResolvedValueOnce({ processed: 1, morePending: true })
    await runInProcess('enqueue', 'fund-a')
    expect(kickWorker).toHaveBeenCalledTimes(1)
  })

  it('never throws, since nothing catches it after the response', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    drainMemoQueue.mockRejectedValueOnce(new Error('db down'))
    await expect(runInProcess('enqueue', 'fund-a')).resolves.toBeUndefined()
    expect(err).toHaveBeenCalled()
  })
})
