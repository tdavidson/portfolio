import { afterEach, describe, expect, it, vi } from 'vitest'
import { memoryAdmin } from './helpers/memory-admin'

vi.mock('@/lib/affinity/credentials', () => ({
  getAffinityKey: vi.fn(async (_admin: unknown, userId: string) => (userId === 'u-keyless' ? null : `key-${userId}`)),
}))

import { buildWritePlan, cleanWriteSettings, resolveFieldValue, sanitizeNoteHtml } from '@/lib/deals/affinity/plan'
import { postAffinityWrite, proposeAffinityWrite, rejectAffinityWrite, saveWriteSettings } from '@/lib/deals/affinity/service'

/**
 * The Affinity write-back: a screened deal proposes a note and mapped field values, a team member
 * approves, and it posts with the owner's key. Existing entries never get their status or owners
 * changed; new companies are added only when the fund allows it. All ids and names are invented.
 */

const LIST = 900
const PASS_FIELD = 901
const STATUS_FIELD = 902
const OWNER_FIELD = 903

const FIELDS = [
  { id: PASS_FIELD, name: 'Pass reason', list_id: LIST, value_type: 2, allows_multiple: true, dropdown_options: [{ id: 11, text: 'Out of scope' }, { id: 12, text: 'Too expensive' }] },
  { id: STATUS_FIELD, name: 'Status', list_id: LIST, value_type: 7, allows_multiple: false, dropdown_options: [{ id: 21, text: 'Form inbound' }, { id: 22, text: 'Active' }] },
  { id: OWNER_FIELD, name: 'Owners', list_id: LIST, value_type: 0, allows_multiple: true, dropdown_options: [] },
]

function fakeAffinity(opts: { org?: boolean; entry?: boolean } = {}) {
  const calls: Array<{ method: string; path: string; body: any; auth: string }> = []
  const fetchMock = vi.fn(async (url: string, init: any = {}) => {
    const path = url.replace('https://api.affinity.co', '')
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ method, path, body, auth: init.headers?.Authorization ?? '' })
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } })
    if (method === 'GET' && path.startsWith('/organizations?')) return json({ organizations: opts.org ? [{ id: 500, name: 'Acme Robotics', domain: 'acme.example' }] : [] })
    if (method === 'GET' && path === '/organizations/500') return json({ id: 500, name: 'Acme Robotics', list_entries: opts.entry ? [{ id: 700, list_id: LIST, entity_id: 500 }] : [] })
    if (method === 'GET' && path.startsWith('/fields')) return json(FIELDS)
    if (method === 'GET' && path.startsWith('/field-values')) return json([{ id: 1, field_id: STATUS_FIELD, entity_id: 500, list_entry_id: 700, value: { id: 22, text: 'Active' } }])
    if (method === 'GET' && path.startsWith('/persons')) return json({ persons: [{ id: 42, type: 1, first_name: 'Jane', last_name: 'Doe', primary_email: 'u2@fund.example', emails: [] }] })
    if (method === 'POST' && path === '/organizations') return json({ id: 500, name: body.name, domain: body.domain })
    if (method === 'POST' && path === `/lists/${LIST}/list-entries`) return json({ id: 700, list_id: LIST, entity_id: body.entity_id })
    if (method === 'POST' && path === '/notes') return json({ id: 800, content: body.content, type: body.type })
    if (method === 'POST' && path === '/field-values') return json({ id: 600 + calls.length, ...body })
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

afterEach(() => vi.unstubAllGlobals())

function seed(settings: Record<string, unknown>) {
  const m = memoryAdmin({
    fund_members: [{ fund_id: 'f1', user_id: 'u1', role: 'admin' }, { fund_id: 'f1', user_id: 'u2', role: 'member' }, { fund_id: 'f1', user_id: 'u-keyless', role: 'member' }],
    affinity_write_settings: [{ fund_id: 'f1', ...settings }],
    affinity_writes: [],
    inbound_emails: [{ id: 'e1', fund_id: 'f1', raw_payload: { Intake: { sourceId: 'src1' } }, routing_reasoning: 'Intake webhook' }],
    inbound_deals: [{ id: 'd1', fund_id: 'f1', email_id: 'e1', company_name: 'Acme Robotics', company_domain: null, company_url: 'https://www.acme.example', owner_user_id: 'u2' }],
    deal_screens: [{
      id: 's1', fund_id: 'f1', deal_id: 'd1', verdict: 'pass', summary: 'Outside the thesis.', fields: { total: 2.1 },
      affinity: { pass_reason: 'Out of scope' }, created_at: '2026-01-05T10:00:00Z',
    }],
  })
  const admin: any = m.admin
  admin.auth = { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@fund.example` } } }) } }
  return { admin, tables: m.tables }
}

const ON = { enabled: true, list_id: LIST, write_note: true, field_map: { pass_reason: PASS_FIELD } }

describe('write-back plan', () => {
  it('never maps the status or owner field, and accepts field-123 ids', () => {
    const s = cleanWriteSettings({ field_map: { a: 'field-901', b: STATUS_FIELD, c: OWNER_FIELD }, status_field_id: STATUS_FIELD, owner_field_id: OWNER_FIELD })
    expect(s.fieldMap).toEqual({ a: PASS_FIELD })
  })

  it('takes values from the screen, the note from the skill when it wrote one, and nothing when off', () => {
    const settings = cleanWriteSettings(ON)
    const deal = { company_name: 'Acme', company_domain: null, company_url: 'acme.example', owner_user_id: 'u2' }
    const screen = { verdict: 'pass', summary: 'x', fields: {}, affinity: { pass_reason: ['Out of scope', 'Too expensive'], note_html: '<p onclick="x">Hi<script>bad()</script></p>' } }
    const built = buildWritePlan({ settings, deal, screen, sourceKey: 'email', date: '2026-01-05' })
    expect(built.ok && built.plan.fields.map(f => f.value)).toEqual(['Out of scope', 'Too expensive'])
    expect(built.ok && built.plan.note?.html).toBe('<p>Hi</p>')
    expect(built.ok && built.plan.company.domain).toBe('acme.example')
    expect(built.ok && built.plan.createEntry).toBe(false)
    expect(buildWritePlan({ settings: cleanWriteSettings({}), deal, screen, sourceKey: 'email', date: 'd' }).ok).toBe(false)
  })

  it('matches dropdown options by text or id', () => {
    expect(resolveFieldValue(FIELDS[0], 'out of SCOPE')).toBe('Out of scope')
    expect(resolveFieldValue(FIELDS[1], 'Form inbound')).toBe(21)
    expect(resolveFieldValue(FIELDS[0], 'Nope')).toBeNull()
    expect(sanitizeNoteHtml('<a href="x">l</a><strong>b</strong>')).toBe('l<strong>b</strong>')
  })
})

describe('write-back flow', () => {
  it('proposes after a screen and posts on approval, with the owner\'s key, to an existing entry', async () => {
    const { admin, tables } = seed(ON)
    const calls = fakeAffinity({ org: true, entry: true })
    const proposed = await proposeAffinityWrite(admin, 'f1', 'd1', 's1')
    expect(proposed.ok && 'write' in proposed.value && proposed.value.write.status).toBe('proposed')
    expect(calls).toHaveLength(0)

    const id = tables.affinity_writes[0].id
    const posted = await postAffinityWrite(admin, 'f1', id, 'u1')
    expect(posted.ok && posted.value.write.status).toBe('posted')
    const writes = calls.filter(c => c.method === 'POST')
    expect(writes.map(c => c.path)).toEqual(['/notes', '/field-values'])
    expect(writes[1].body).toMatchObject({ field_id: PASS_FIELD, value: 'Out of scope', list_entry_id: 700 })
    expect(calls[0].auth).toBe('Basic ' + Buffer.from(':key-u2').toString('base64'))
    // Status and owners on an existing entry are never touched.
    expect(writes.some(c => c.body?.field_id === STATUS_FIELD || c.body?.field_id === OWNER_FIELD)).toBe(false)

    // Approving twice does not post twice.
    expect((await postAffinityWrite(admin, 'f1', id, 'u1')).ok).toBe(false)
  })

  it('skips a company not in Affinity when creating entries is off', async () => {
    const { admin, tables } = seed(ON)
    const calls = fakeAffinity({ org: false })
    await proposeAffinityWrite(admin, 'f1', 'd1', 's1')
    const out = await postAffinityWrite(admin, 'f1', tables.affinity_writes[0].id, 'u1')
    expect(out.ok && out.value.write.status).toBe('skipped')
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0)
  })

  it('adds a new company with its source\'s status and owner when allowed, and auto-posts when on', async () => {
    const { admin, tables } = seed({
      ...ON, auto_post: true, create_entries: true, status_field_id: STATUS_FIELD, owner_field_id: OWNER_FIELD,
      status_by_source: { 'intake:src1': 'Form inbound', default: 'Active' },
    })
    const calls = fakeAffinity({ org: false })
    const out = await proposeAffinityWrite(admin, 'f1', 'd1', 's1')
    expect(out.ok && 'write' in out.value && out.value.write.status).toBe('posted')
    const posts = calls.filter(c => c.method === 'POST')
    expect(posts.map(c => c.path)).toEqual(['/organizations', `/lists/${LIST}/list-entries`, '/field-values', '/field-values', '/notes', '/field-values'])
    expect(posts[2].body).toMatchObject({ field_id: STATUS_FIELD, value: 21 })
    expect(posts[3].body).toMatchObject({ field_id: OWNER_FIELD, value: 42 })
    expect(tables.affinity_writes[0].result.createdEntry).toBe(true)
  })

  it('falls back to the writer\'s key, fails clearly with none, and can be rejected', async () => {
    const { admin, tables } = seed(ON)
    tables.inbound_deals[0].owner_user_id = 'u-keyless'
    fakeAffinity({ org: true, entry: true })
    await proposeAffinityWrite(admin, 'f1', 'd1', 's1')
    const id = tables.affinity_writes[0].id
    const failed = await postAffinityWrite(admin, 'f1', id, 'u1')
    expect(failed.ok && failed.value.write.status).toBe('failed')
    expect(failed.ok && failed.value.write.error).toMatch(/connected Affinity/)

    expect((await saveWriteSettings(admin, 'f1', 'u1', { writer_user_id: 'u1' })).ok).toBe(true)
    const retried = await postAffinityWrite(admin, 'f1', id, 'u1')
    expect(retried.ok && retried.value.write).toMatchObject({ status: 'posted', asUserId: 'u1' })
    expect((await rejectAffinityWrite(admin, 'f1', id, 'u1')).ok).toBe(false)
  })

  it('stays quiet when write-back is off, and refuses to turn on without a list', async () => {
    const { admin, tables } = seed({ enabled: false })
    const out = await proposeAffinityWrite(admin, 'f1', 'd1', 's1')
    expect(out.ok && 'skipped' in out.value).toBe(true)
    expect(tables.affinity_writes).toHaveLength(0)
    expect((await saveWriteSettings(admin, 'f1', 'u1', { enabled: true, list_id: null })).ok).toBe(false)
  })
})
