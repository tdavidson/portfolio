import { describe, it, expect, vi, beforeEach } from 'vitest'

// Sending call receipts and publishing capital account statements from chat: a review first, a
// token tying the request to it, and an executor that sends exactly what was reviewed
// (lib/accounting/receipt-review.ts, lib/accounting/lp-statement-publish-review.ts and their
// pending actions).

const m = vi.hoisted(() => ({
  candidates: [] as any[],
  groups: [] as any[],
  tables: {} as Record<string, any>,
  summary: [] as any[],
  sendReceipts: vi.fn(),
  publishStatements: vi.fn(),
}))

vi.mock('@/lib/accounting/receipt-candidates', () => ({
  receiptCandidates: async () => ({ call: { id: 'call1', date: '2026-10-13', number: 3, description: 'Acme round' }, candidates: m.candidates }),
}))
vi.mock('@/lib/lp-recipients', () => ({ resolveLpEmailRecipients: async () => m.groups }))
vi.mock('@/lib/email', () => ({ getOutboundConfig: async () => (m.tables.provider ? { provider: 'test' } : null) }))
vi.mock('@/lib/accounting/notices', () => ({ sendReceipts: m.sendReceipts }))
vi.mock('@/lib/accounting/vehicle-resolver', () => ({ resolveVehicle: async (_a: any, _f: string, v?: string) => v ?? 'Fund I' }))
vi.mock('@/lib/accounting/capital-calls', () => ({ lpCapitalSummary: async () => m.summary }))
vi.mock('@/lib/accounting/vehicle-id', () => ({ vehicleIdByName: async () => 'v1' }))
vi.mock('@/lib/accounting/statement-basis-default', () => ({
  resolveStatementBasis: async (_a: any, _f: string, _g: string, b: unknown) => (b == null ? 'fair_value' : b === 'bogus' ? { error: 'Unknown basis' } : b),
}))
vi.mock('@/lib/accounting/lp-statement-publish', () => ({ publishLpStatements: m.publishStatements }))

/** Answers each table from m.tables, whatever the filters. */
const admin: any = {
  from: (table: string) => {
    const rows = () => m.tables[table] ?? []
    const q: any = {
      select: () => q, eq: () => q, in: () => q, lte: () => q, gte: () => q, limit: () => q,
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (ok: any, bad: any) => Promise.resolve({ data: rows(), error: null }).then(ok, bad),
    }
    return q
  },
}

import { reviewCallReceipts } from '@/lib/accounting/receipt-review'
import { previewSendCallReceipts, STALE_RECEIPT_PREVIEW_MESSAGE } from '@/lib/pending-actions/call-receipts'
import { executeSendCallReceipts } from '@/lib/pending-actions/call-receipts-send'
import { reviewStatementPublish } from '@/lib/accounting/lp-statement-publish-review'
import { previewPublishLpStatements } from '@/lib/pending-actions/lp-statements'
import { executePublishLpStatements } from '@/lib/pending-actions/lp-statements-publish'
import { previewBlockers } from '@/lib/pending-actions/blockers'

const ctx = { fundId: 'f1', group: 'Fund I' }
const deps = { admin, fundId: 'f1', userId: 'u1', access: {} as any }
const email = { delivery: 'attachment' as const, subject: null, message: null }

beforeEach(() => {
  m.candidates = [
    { lineId: 'l1', lpEntityId: 'lp1', name: 'Alpha LP', received: 600_000, receivedOn: '2026-10-20', outstanding: 0, lastReceiptAt: null, due: true, investorId: 'inv1' },
    { lineId: 'l2', lpEntityId: 'lp2', name: 'Beta LP', received: 100_000, receivedOn: '2026-10-21', outstanding: 300_000, lastReceiptAt: '2026-10-22T09:00:00Z', due: false, investorId: 'inv2' },
  ]
  m.groups = [{ investorIds: ['inv1'], primaryEmail: 'alpha@fund.example', ccEmails: [], viaContact: false }]
  m.tables = {
    provider: true,
    fund_settings: [{ lp_portal_enabled: true }],
    lp_entities: [{ id: 'lp1', investor_id: 'inv1' }, { id: 'lp2', investor_id: null }],
    fiscal_periods: [{ id: 'p1', status: 'closed', close_reviews: [{ status: 'approved' }] }],
  }
  m.summary = [
    { lpEntityId: 'lp1', name: 'Alpha LP', commitment: 1_000_000, called: 600_000, funded: 600_000 },
    { lpEntityId: 'lp2', name: 'Beta LP', commitment: 500_000, called: 300_000, funded: 100_000 },
  ]
  m.sendReceipts.mockReset().mockResolvedValue({ receipts: [{ lineId: 'l1', name: 'Alpha LP', documentId: 'd1' }], errors: [], send: { sent: 1, failures: [], skipped: [] } })
  m.publishStatements.mockReset().mockResolvedValue({ ok: true, value: { period: { label: 'Q3 2026' }, basis: 'fair_value', published: [], errors: [], count: 2 } })
})

describe('call receipts', () => {
  it('selects the lines due a receipt by default, with who each would be emailed to', async () => {
    const r = await reviewCallReceipts(admin, ctx, 'call1', { email })
    if (!r.ok) throw new Error(r.error)
    expect(r.value.receipts.map(x => [x.lineId, x.to, x.via])).toEqual([['l1', 'alpha@fund.example', 'portal']])
    expect(r.value.flags).toEqual([])
    const again = await reviewCallReceipts(admin, ctx, 'call1', { lineIds: ['l2'], email })
    if (!again.ok) throw new Error(again.error)
    expect(again.value.flags.map(f => f.code)).toEqual(['not_emailed'])
    expect(await reviewCallReceipts(admin, ctx, 'call1', { lineIds: ['l9'] })).toMatchObject({ ok: false, status: 400 })
  })

  it('blocks with nothing due, a line under settlement review, or no email provider', async () => {
    m.candidates[0].due = false
    const none = await reviewCallReceipts(admin, ctx, 'call1')
    if (!none.ok) throw new Error(none.error)
    expect(previewBlockers({ summary: '', details: { flags: none.value.flags } })).toContain('No selected line')
    m.candidates[0] = { ...m.candidates[0], due: true, settlementReview: 'manual' }
    m.tables.provider = false
    const blocked = await reviewCallReceipts(admin, ctx, 'call1', { email })
    if (!blocked.ok) throw new Error(blocked.error)
    expect(blocked.value.flags.filter(f => f.severity === 'blocker').map(f => f.code).sort()).toEqual(['no_email_provider', 'settlement_review'])
  })

  it('sends exactly the reviewed lines, and refuses once money moved', async () => {
    const r = await reviewCallReceipts(admin, ctx, 'call1', { email })
    if (!r.ok) throw new Error(r.error)
    const out = await executeSendCallReceipts(deps, { vehicle: 'Fund I', callId: 'call1', email, previewToken: r.value.previewToken })
    expect(out).toMatchObject({ receipts: 1, sent: 1 })
    expect(m.sendReceipts).toHaveBeenCalledWith(admin, { fundId: 'f1', group: 'Fund I', userId: 'u1' }, 'call1', { lineIds: ['l1'], email })

    m.candidates[0].received = 650_000
    const stale = await previewSendCallReceipts(deps, { vehicle: 'Fund I', callId: 'call1', email, previewToken: r.value.previewToken })
    expect(previewBlockers(stale)).toContain('changed since they were previewed')
    await expect(executeSendCallReceipts(deps, { vehicle: 'Fund I', callId: 'call1', email, previewToken: r.value.previewToken }))
      .rejects.toThrow(STALE_RECEIPT_PREVIEW_MESSAGE)
    expect(m.sendReceipts).toHaveBeenCalledTimes(1)
  })
})

describe('publishing capital account statements', () => {
  const req = { start: '2026-07-01', end: '2026-09-30' }

  it('lists every partner and flags one with no investor to share with', async () => {
    const r = await reviewStatementPublish(admin, ctx, req)
    if (!r.ok) throw new Error(r.error)
    expect(r.value.basis).toBe('fair_value')
    expect(r.value.partners.map(p => [p.name, p.investorId])).toEqual([['Alpha LP', 'inv1'], ['Beta LP', null]])
    expect(r.value.flags.map(f => f.code)).toEqual(['not_shared'])
    expect(await reviewStatementPublish(admin, ctx, { ...req, basis: 'bogus' })).toMatchObject({ ok: false, status: 400 })
  })

  it('blocks a period not closed, or a close not approved, unless force asks for an interim statement', async () => {
    m.tables.fiscal_periods = []
    const open = await reviewStatementPublish(admin, ctx, req)
    if (!open.ok) throw new Error(open.error)
    expect(open.value.flags.find(f => f.code === 'not_closed')?.severity).toBe('blocker')
    const forced = await reviewStatementPublish(admin, ctx, { ...req, force: true })
    if (!forced.ok) throw new Error(forced.error)
    expect(forced.value.flags.find(f => f.code === 'interim_statement')?.severity).toBe('warning')
    m.tables.fiscal_periods = [{ id: 'p1', status: 'closed', close_reviews: [{ status: 'prepared' }] }]
    const prepared = await reviewStatementPublish(admin, ctx, req)
    if (!prepared.ok) throw new Error(prepared.error)
    expect(prepared.value.flags.find(f => f.code === 'not_approved')?.severity).toBe('blocker')
  })

  it('publishes exactly the reviewed partners, period and basis, and refuses once a figure moved', async () => {
    const r = await reviewStatementPublish(admin, ctx, req)
    if (!r.ok) throw new Error(r.error)
    const out = await executePublishLpStatements(deps, { vehicle: 'Fund I', ...req, previewToken: r.value.previewToken })
    expect(out).toMatchObject({ published: 2 })
    expect(m.publishStatements).toHaveBeenCalledWith(admin, { fundId: 'f1', group: 'Fund I', userId: 'u1' }, {
      period: r.value.period, basis: 'fair_value', lpEntityIds: ['lp1', 'lp2'], force: false,
    })

    m.summary[1].funded = 150_000
    const stale = await previewPublishLpStatements(deps, { vehicle: 'Fund I', ...req, previewToken: r.value.previewToken })
    expect(previewBlockers(stale)).toContain('changed since they were previewed')
    await expect(executePublishLpStatements(deps, { vehicle: 'Fund I', ...req, previewToken: r.value.previewToken })).rejects.toThrow('changed since')
    expect(m.publishStatements).toHaveBeenCalledTimes(1)
  })
})
