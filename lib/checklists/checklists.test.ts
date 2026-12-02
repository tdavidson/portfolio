import { describe, it, expect } from 'vitest'

/**
 * Checklists (lib/checklists): pins who may see and work them (the record's own area), the shape
 * of a template, the item rule (a reason for not applicable and flagged, evidence or a passing
 * check for an assistant's tick), the review rule (maker and checker apart, open items warn,
 * required items refuse, no API key reviews), and that every door reaches the same rule.
 */

import { CHECKS } from './check-catalogue'
import { RUNNER_KEYS } from './checks'
import { STARTERS } from './starters'
import { keyFrom, parseItems } from './templates'
import { checklistLink, itemChangeProblem, parseEvidence, reviewProblem, visibleTo } from './index'
import { periodKey, quarterEnd } from './subjects'
import { RECORD_TYPES, checklistAccessProblem, countItems, readableRecordTypes, writableRecordTypes } from './types'
import type { AccessContext, AccessLevel } from '@/lib/access/effective'
import type { Domain } from '@/lib/access/domains'
import { DEFAULT_FEATURE_VISIBILITY, type FeatureVisibilityMap } from '@/lib/types/features'
import { authorizeToolCall, getTool, toolListedFor } from '@/lib/accounting/agent-tools'
import { CHECKLIST_TOOL_MANIFEST } from '@/lib/agent/checklist-tools-manifest'
import type { ResolvedKey } from '@/lib/accounting/api-keys'

const ALL_ON = Object.fromEntries(Object.keys(DEFAULT_FEATURE_VISIBILITY).map(k => [k, 'everyone'])) as FeatureVisibilityMap
const person = (
  role: AccessContext['role'],
  grants: Partial<Record<Domain, AccessLevel>> = {},
  vehicles: AccessContext['vehicles'] = { all: true, ids: [] },
): AccessContext => ({ fundId: 'f1', userId: 'u1', role, features: ALL_ON, grants, defaults: {}, vehicles })
/** Only the named grants: every other area explicitly none, so a domain's default does not leak in. */
const only = (grants: Partial<Record<Domain, AccessLevel>>) => ({
  accounting: 'none', lp_capital: 'none', lp_relations: 'none', portfolio: 'none', ...grants,
}) as Partial<Record<Domain, AccessLevel>>
const key = (scopes: ('read' | 'write')[] = ['read', 'write']): ResolvedKey => ({ fundId: 'f1', keyId: 'k1', userId: 'u1', role: 'member', scopes })

describe('who may see and work a checklist', () => {
  it('follows the record\'s area: accounting for a close, LP capital for a call, LP relations for a letter', () => {
    const bookkeeper = person('member', only({ accounting: 'write' }))
    expect(checklistAccessProblem(bookkeeper, { recordType: 'period_close', need: 'write' })).toBeNull()
    expect(checklistAccessProblem(person('member', only({ lp_capital: 'write' })), { recordType: 'period_close', need: 'read' })).toMatch(/cannot see period close/)
    // The books grant the partners' capital (DOMAIN_META.lp_capital.impliedBy), so calls come with them; letters do not.
    expect(checklistAccessProblem(bookkeeper, { recordType: 'lp_letter', need: 'read' })).toMatch(/cannot see LP letter/)
    expect(readableRecordTypes(bookkeeper)).toEqual(['period_close', 'capital_call', 'distribution', 'lp_statements'])

    const lpOps = person('member', only({ lp_capital: 'write', lp_relations: 'read' }))
    expect(writableRecordTypes(lpOps)).toEqual(['capital_call', 'distribution', 'lp_statements'])
    expect(checklistAccessProblem(lpOps, { recordType: 'lp_letter', need: 'read' })).toBeNull()
    expect(checklistAccessProblem(lpOps, { recordType: 'lp_letter', need: 'write' })).toMatch(/cannot change LP letter/)
  })

  it('lets a reader see but not work, and the read-only demo change nothing', () => {
    const auditor = person('member', only({ accounting: 'read' }))
    expect(checklistAccessProblem(auditor, { recordType: 'period_close', need: 'read' })).toBeNull()
    expect(checklistAccessProblem(auditor, { recordType: 'period_close', need: 'write' })).toMatch(/cannot change/)
    expect(checklistAccessProblem(person('viewer', only({ accounting: 'write' })), { need: 'write' })).toMatch(/read-only demo/)
  })

  it('needs some record type for a list, and refuses an unknown one', () => {
    expect(checklistAccessProblem(person('member', only({ portfolio: 'write' })), { need: 'read' })).toMatch(/any area/)
    expect(checklistAccessProblem(person('admin'), { recordType: 'k1', need: 'read' })).toMatch(/Unknown record type/)
  })

  it('hides a checklist on an entity outside the person\'s scope', () => {
    const scoped = person('member', only({ lp_capital: 'read' }), { all: false, ids: ['v1'] })
    expect(visibleTo(scoped, { record_type: 'distribution', vehicle_id: 'v1' })).toBe(true)
    expect(visibleTo(scoped, { record_type: 'distribution', vehicle_id: 'v2' })).toBe(false)
    expect(visibleTo(scoped, { record_type: 'period_close', vehicle_id: 'v1' })).toBe(false)
  })
})

describe('templates', () => {
  it('makes unique keys from labels and keeps a key it is given', () => {
    const r = parseItems([{ label: 'Bank reconciled' }, { label: 'Bank reconciled' }, { key: 'kept', label: 'Renamed' }], 'period_close')
    expect('items' in r && r.items.map(i => i.key)).toEqual(['bank_reconciled', 'bank_reconciled_2', 'kept'])
    expect(keyFrom('  ')).toBe('item')
  })

  it('refuses an empty list, a missing label, and a check that does not fit the record type', () => {
    expect(parseItems([], 'period_close')).toEqual({ error: expect.stringMatching(/at least one/) })
    expect(parseItems([{ control: 'x' }], 'period_close')).toEqual({ error: expect.stringMatching(/needs a label/) })
    expect(parseItems([{ label: 'Posted', auto_check: 'call_posted' }], 'distribution')).toEqual({ error: expect.stringMatching(/does not apply/) })
    expect(parseItems([{ label: 'X', auto_check: 'nope' }], 'distribution')).toEqual({ error: expect.stringMatching(/unknown automatic check/) })
  })

  it('ships a valid generic starter for every record type', () => {
    for (const t of RECORD_TYPES) {
      const s = STARTERS.find(x => x.recordType === t)
      expect(s, t).toBeDefined()
      expect('items' in parseItems(s!.items, t), t).toBe(true)
    }
  })

  it('runs every check it lists, and offers the same checks over MCP', () => {
    expect(RUNNER_KEYS.sort()).toEqual(CHECKS.map(c => c.key).sort())
    const save = CHECKLIST_TOOL_MANIFEST.find(t => t.name === 'checklist_template_save')!
    expect(save.inputSchema.properties.items.items.properties.auto_check.enum.sort()).toEqual(CHECKS.map(c => c.key).sort())
  })
})

describe('working an item', () => {
  const base = { checklistStatus: 'open', note: '', evidence: [], via: 'web' as const, hasAutoCheck: false }

  it('needs a reason for not applicable and flagged', () => {
    expect(itemChangeProblem({ ...base, status: 'not_applicable' })).toMatch(/why/)
    expect(itemChangeProblem({ ...base, status: 'flagged' })).toMatch(/wrong/)
    expect(itemChangeProblem({ ...base, status: 'not_applicable', note: 'No new partners this quarter' })).toBeNull()
  })

  it('lets a person tick in the app, and an assistant only with evidence or a passing check', () => {
    expect(itemChangeProblem({ ...base, status: 'done' })).toBeNull()
    expect(itemChangeProblem({ ...base, status: 'done', via: 'mcp' })).toMatch(/Attach evidence/)
    expect(itemChangeProblem({ ...base, status: 'done', via: 'mcp', evidence: [{ kind: 'text', value: 'Statement balance 100,000 ties' }] })).toBeNull()
    expect(itemChangeProblem({ ...base, status: 'done', via: 'api', hasAutoCheck: true, checkPassed: false })).toMatch(/does not pass/)
    expect(itemChangeProblem({ ...base, status: 'done', via: 'mcp', hasAutoCheck: true, checkPassed: true })).toBeNull()
  })

  it('changes nothing on an approved checklist', () => {
    expect(itemChangeProblem({ ...base, checklistStatus: 'approved', status: 'done' })).toMatch(/Reopen/)
  })

  it('cleans evidence', () => {
    expect(parseEvidence(['  ', 'Tied to the bank statement'])).toEqual({ evidence: [{ kind: 'text', value: 'Tied to the bank statement' }] })
    expect(parseEvidence([{ kind: 'link', value: 'https://fund.example/doc', label: 'Statement' }])).toEqual({ evidence: [{ kind: 'link', value: 'https://fund.example/doc', label: 'Statement' }] })
    expect(parseEvidence([{ kind: 'record' }])).toEqual({ error: expect.stringMatching(/needs a value/) })
  })
})

describe('reviewing', () => {
  const items = [
    { status: 'done' as const, required: false, label: 'Bank reconciled' },
    { status: 'open' as const, required: false, label: 'Valuations updated' },
  ]
  const base = { decision: 'approve' as const, status: 'open', items, workedItems: false, otherWriters: 2, acknowledgeOpen: false, comment: '', byKey: false }

  it('warns about open items and approves once acknowledged', () => {
    expect(reviewProblem(base)).toMatchObject({ status: 409, extra: { needsAcknowledgement: true } })
    expect(reviewProblem({ ...base, acknowledgeOpen: true })).toEqual({ ok: true, selfApproved: false, openAtApproval: 1 })
  })

  it('refuses while a required item is open, acknowledged or not', () => {
    const req = [{ ...items[1], required: true }]
    expect(reviewProblem({ ...base, items: req, acknowledgeOpen: true })).toMatchObject({ status: 409, error: expect.stringMatching(/Required item/) })
  })

  it('keeps maker and checker apart, unless nobody else could review', () => {
    const done = [items[0]]
    expect(reviewProblem({ ...base, items: done, workedItems: true })).toMatchObject({ status: 403, error: expect.stringMatching(/someone else/) })
    expect(reviewProblem({ ...base, items: done, workedItems: true, otherWriters: 0 })).toEqual({ ok: true, selfApproved: true, openAtApproval: 0 })
  })

  it('never lets an API key review', () => {
    expect(reviewProblem({ ...base, byKey: true })).toMatchObject({ status: 403 })
  })

  it('needs a comment to decline or reopen, and reopens only an approved checklist', () => {
    expect(reviewProblem({ ...base, decision: 'decline' })).toMatchObject({ status: 400 })
    expect(reviewProblem({ ...base, decision: 'decline', comment: 'Valuations first' })).toMatchObject({ ok: true })
    expect(reviewProblem({ ...base, decision: 'reopen', comment: 'Late invoice' })).toMatchObject({ status: 409 })
    expect(reviewProblem({ ...base, decision: 'reopen', status: 'approved', comment: 'Late invoice' })).toMatchObject({ ok: true })
    expect(reviewProblem({ ...base, status: 'approved' })).toMatchObject({ status: 409 })
  })
})

describe('the tool door', () => {
  it('lists the tools for anyone who can see a record type, and checks the call\'s own type', () => {
    const list = getTool('checklists')!
    const save = getTool('checklist_template_save')!
    const lpOps = person('member', only({ lp_capital: 'write' }))
    expect(toolListedFor(lpOps, list)).toBe(true)
    expect(toolListedFor(person('member', only({ portfolio: 'write' })), list)).toBe(false)
    expect(authorizeToolCall(save, key(), lpOps, { record_type: 'distribution' })).toBeNull()
    expect(authorizeToolCall(save, key(), lpOps, { record_type: 'period_close' })).toMatch(/cannot change period close/)
    expect(authorizeToolCall(save, key(['read']), lpOps, { record_type: 'distribution' })).toMatch(/read-only/)
  })

  it('ticks run at once from a chat; the review waits for a person', () => {
    expect(getTool('checklist_update_item')!.runsDirectly).toBe(true)
    expect(getTool('checklist_review')!.runsDirectly).toBeUndefined()
  })
})

describe('where a checklist is worked', () => {
  const V = '00000000-0000-4000-8000-000000000001'
  const S = '00000000-0000-4000-8000-000000000002'
  it('links to the record\'s own page, opening the checklist there', () => {
    expect(checklistLink({ id: 'c1', record_type: 'capital_call', subject_id: S, vehicle_id: V })).toBe(`/funds/${V}/capital-accounts?checklist=c1`)
    expect(checklistLink({ id: 'c1', record_type: 'distribution', subject_id: S, vehicle_id: V })).toBe(`/funds/${V}/capital-accounts?checklist=c1`)
    expect(checklistLink({ id: 'c1', record_type: 'period_close', vehicle_id: V })).toBe(`/funds/${V}/periods?checklist=c1`)
    expect(checklistLink({ id: 'c1', record_type: 'lp_statements', vehicle_id: V })).toBe(`/funds/${V}/review?checklist=c1`)
    expect(checklistLink({ id: 'c1', record_type: 'lp_letter', subject_id: S, vehicle_id: null })).toBe(`/letters/${S}?checklist=c1`)
  })
  it('falls back to the funds page when the record has no vehicle', () => {
    expect(checklistLink({ id: 'c1', record_type: 'capital_call', subject_id: S, vehicle_id: null })).toBe('/funds')
  })
})

describe('helpers', () => {
  it('counts items and finds quarter ends', () => {
    expect(countItems([{ status: 'done' }, { status: 'open' }, { status: 'not_applicable' }, { status: 'flagged' }]))
      .toEqual({ total: 4, done: 1, notApplicable: 1, flagged: 1, open: 1 })
    expect(quarterEnd(2024, 1)).toBe('2024-03-31')
    expect(quarterEnd(2024, 2)).toBe('2024-06-30')
    expect(periodKey('v1', '2024-12-31')).toBe('v1:2024-12-31')
  })
})
