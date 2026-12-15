import { describe, expect, it } from 'vitest'
import { isStuckInQueue, STUCK_AFTER_MS } from '@/components/diligence/start-now'

const now = Date.parse('2026-01-01T12:00:00Z')
const ago = (ms: number) => new Date(now - ms).toISOString()

describe('isStuckInQueue', () => {
  it('offers Start now only for a job queued past the limit and not started', () => {
    expect(isStuckInQueue({ status: 'pending', started_at: null, enqueued_at: ago(STUCK_AFTER_MS + 1) }, now)).toBe(true)
    expect(isStuckInQueue({ status: 'pending', started_at: null, enqueued_at: ago(5_000) }, now)).toBe(false)
    expect(isStuckInQueue({ status: 'running', started_at: ago(1), enqueued_at: ago(STUCK_AFTER_MS * 2) }, now)).toBe(false)
    expect(isStuckInQueue({ status: 'pending', started_at: null, enqueued_at: null }, now)).toBe(false)
    expect(isStuckInQueue(null, now)).toBe(false)
  })
})
