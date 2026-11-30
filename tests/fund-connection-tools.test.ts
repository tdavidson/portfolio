import { beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryAdmin } from './helpers/memory-admin'

/**
 * Fund connection pairs from chat and the API (lib/agent/fund-connection-tools.ts): the tools name
 * our investor however the LPs page finds it (name, alternate name, id), pick the connection, and
 * hand the request to the same functions as Settings → Fund connections.
 */

const fc = vi.hoisted(() => ({
  listConnections: vi.fn(),
  connectionPairs: vi.fn(),
  approvePairs: vi.fn(),
  removePair: vi.fn(),
}))
vi.mock('@/lib/fund-connections', () => fc)
const limited = vi.hoisted(() => ({ value: null as unknown }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => limited.value }))

import { FUND_CONNECTION_HANDLERS as H, resolveConnection, toPairRequest } from '@/lib/agent/fund-connection-tools'
import { accessDomainFor, getTool } from '@/lib/accounting/agent-tools'
import { shouldStage } from '@/lib/agent/dispatch'

const conn = (id: string, otherFundName: string, status = 'active') => ({ id, status, direction: 'incoming', otherFundId: `f-${id}`, otherFundName, requestedAt: '', respondedAt: null, pairs: { approved: 0, awaitingUs: 0, awaitingThem: 0 } })

let store: ReturnType<typeof memoryAdmin>
const ctx = () => ({ admin: store.admin, fundId: 'f1', portfolioGroup: '', userId: 'u1', access: {} }) as any

beforeEach(() => {
  vi.clearAllMocks()
  limited.value = null
  store = memoryAdmin({
    lp_investors: [
      { id: 'inv-1', fund_id: 'f1', name: 'Northwind Partners LLC', alternate_name: 'Jane Doe' },
      { id: 'inv-2', fund_id: 'f1', name: 'Acme' },
    ],
  })
  fc.listConnections.mockResolvedValue([conn('c1', 'Example Fund I')])
  fc.approvePairs.mockResolvedValue({ changed: 1, skipped: [] })
})

describe('fund connection pair tools', () => {
  it('are admin-only writes, staged from a chat, read through one listing tool', () => {
    for (const name of ['fund_connection_pairs', 'pair_connected_investors', 'unpair_connected_investors']) {
      expect(accessDomainFor(getTool(name)!), name).toBe('admin')
    }
    expect(getTool('fund_connection_pairs')!.scope).toBe('read')
    expect(shouldStage(getTool('pair_connected_investors')!, {}, { keyId: 'oauth:claude' })).toBe(true)
  })

  it('takes their side by id when it is one and by exact name otherwise, or neither to approve theirs', () => {
    expect(toPairRequest('a', '0b1c2d3e-4f50-4617-8899-aabbccddeeff')).toEqual({ ourInvestorId: 'a', theirInvestorId: '0b1c2d3e-4f50-4617-8899-aabbccddeeff' })
    expect(toPairRequest('a', ' Northwind Capital ')).toEqual({ ourInvestorId: 'a', theirMatch: 'Northwind Capital' })
    expect(toPairRequest('a', undefined)).toEqual({ ourInvestorId: 'a' })
  })

  it('uses the only active connection, or the one named, and says which exist otherwise', async () => {
    expect((await resolveConnection(store.admin, 'f1')).id).toBe('c1')
    fc.listConnections.mockResolvedValue([conn('c1', 'Example Fund I'), conn('c2', 'Example Fund II'), conn('c3', 'Gone', 'pending')])
    await expect(resolveConnection(store.admin, 'f1')).rejects.toThrow('name one: Example Fund I, Example Fund II')
    expect((await resolveConnection(store.admin, 'f1', 'example fund ii')).id).toBe('c2')
    await expect(resolveConnection(store.admin, 'f1', 'Gone')).rejects.toThrow('No active connection')
  })

  it('pairs our investor found by alternate name, and reports what could not be paired by name', async () => {
    fc.approvePairs.mockResolvedValue({ changed: 1, skipped: [{ ourInvestorId: 'inv-2', reason: 'No single investor of the other fund has that exact name or email.' }] })
    const out = await H.pair_connected_investors(ctx(), { pairs: [
      { ours: 'Jane Doe', theirs: 'Northwind Capital' },
      { ours: 'Acme', theirs: 'Nobody' },
      { ours: 'Missing Person', theirs: 'X' },
    ] }) as any
    expect(fc.approvePairs).toHaveBeenCalledWith(store.admin, {
      fundId: 'f1', userId: 'u1', connectionId: 'c1',
      requests: [{ ourInvestorId: 'inv-1', theirMatch: 'Northwind Capital' }, { ourInvestorId: 'inv-2', theirMatch: 'Nobody' }],
    })
    expect(out.changed).toBe(1)
    expect(out.skipped.map((s: any) => s.ours)).toEqual(['Missing Person', 'Acme'])
  })

  it('shares the Settings route\'s hourly limit', async () => {
    limited.value = { status: 429 }
    await expect(H.pair_connected_investors(ctx(), { pairs: [{ ours: 'Acme', theirs: 'X' }] })).rejects.toThrow('Too many')
    expect(fc.approvePairs).not.toHaveBeenCalled()
  })

  it('unpairs by our investor, and refuses one that is not paired', async () => {
    fc.connectionPairs.mockResolvedValue({ pairs: [{ id: 'link-1', ours: { id: 'inv-1', name: 'Northwind Partners LLC' }, theirs: { id: 't1', name: 'Northwind Capital' } }], suggestions: [], unpaired: [] })
    const out = await H.unpair_connected_investors(ctx(), { investor: 'Northwind Partners LLC' }) as any
    expect(fc.removePair).toHaveBeenCalledWith(store.admin, { fundId: 'f1', userId: 'u1', connectionId: 'c1', linkId: 'link-1' })
    expect(out.removed).toEqual({ ours: 'Northwind Partners LLC', theirs: 'Northwind Capital' })
    await expect(H.unpair_connected_investors(ctx(), { investor: 'Acme' })).rejects.toThrow('not in a pair')
  })
})
