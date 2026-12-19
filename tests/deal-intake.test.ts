import { describe, expect, it, vi } from 'vitest'
import { memoryAdmin } from './helpers/memory-admin'

vi.mock('@/lib/cron/kick', () => ({ kickCron: vi.fn(async () => {}), cronBaseUrl: () => 'https://app.example' }))

import { getPath, guessKey, mapPayload, parseIntakeBody, payloadToMarkdown, stripExcluded } from '@/lib/deals/intake/mapping'
import { createIntakeSource, processIntakeEvent, receiveIntake, rotateIntakeToken, updateIntakeSource } from '@/lib/deals/intake/service'
import { DEALS_HANDLERS } from '@/lib/agent/deals-tools'
import { adminOnlyToolLabel } from '@/lib/access/admin-only'

/**
 * Intake webhooks: another tool posts a deal as JSON, and it becomes a deal like a forwarded pitch,
 * with the whole post kept as its report, its owner from the post or the source, and no second deal
 * for a repeated post.
 */

const REPORT = {
  id: 'rep-1',
  company: { name: 'Acme Robotics', website: 'https://acme.example' },
  founder: 'Jane Doe',
  email: 'jane@acme.example',
  summary: 'Warehouse robots for small retailers.',
  analysis: { market: 'Large and growing.', risks: ['Hardware margins', 'Long sales cycles'] },
  partner_email: 'u2@fund.example',
}

function seed() {
  const m = memoryAdmin({
    fund_settings: [{ fund_id: 'f1', deal_default_owner_id: null }],
    fund_members: [{ id: 'm1', fund_id: 'f1', user_id: 'u1', role: 'admin' }, { id: 'm2', fund_id: 'f1', user_id: 'u2', role: 'member' }],
    deal_intake_sources: [], deal_intake_events: [], inbound_emails: [], inbound_deals: [], deal_screening_skills: [],
  })
  const admin: any = m.admin
  admin.storage = { from: () => ({ upload: async () => ({ error: null }) }) }
  admin.rpc = async (_fn: string, args: any) => ({ data: args.p_email === 'u2@fund.example' ? [{ user_id: 'u2', member_role: 'member' }] : [], error: null })
  admin.auth = { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@fund.example` } } }) } }
  return { admin, tables: m.tables }
}

describe('intake mapping', () => {
  it('reads paths and common names', () => {
    expect(getPath(REPORT, 'analysis.risks[1]')).toBe('Long sales cycles')
    const m = mapPayload(REPORT, { company_name: 'company.name', company_url: 'company.website' })
    expect(m).toMatchObject({
      company_name: 'Acme Robotics', company_url: 'https://acme.example', founder_name: 'Jane Doe',
      founder_email: 'jane@acme.example', pitch: 'Warehouse robots for small retailers.', external_id: 'rep-1',
      owner_email: 'u2@fund.example',
    })
  })

  it('keeps the whole post as a readable report', () => {
    const md = payloadToMarkdown(REPORT, 'Report')
    expect(md).toContain('Large and growing.')
    expect(md).toContain('- Hardware margins')
  })

  it('takes JSON or a form post, and refuses anything else', () => {
    expect(parseIntakeBody('{"company":"Acme"}', 'application/json').ok).toBe(true)
    const form = parseIntakeBody('company=Acme&email=a%40acme.example', 'application/x-www-form-urlencoded')
    expect(form.ok && form.payload.email).toBe('a@acme.example')
    expect(parseIntakeBody('[1,2]', 'application/json').ok).toBe(false)
    expect(parseIntakeBody('nope', 'application/json').ok).toBe(false)
  })
})

describe('intake from any form', () => {
  // Invented questions, worded the way forms ask them.
  const FORM = {
    'Timestamp': '2026-01-05 10:00',
    'Email Address': 'jane@acme.example',
    'What is your first and last name?': 'Jane Doe',
    "What's the name of your company? ": 'Acme Robotics',
    'Company website (e.g. acme.example).': 'https://acme.example',
    'Describe your company in a few sentences.': 'Robots for warehouses.',
    'Who referred you to us?': 'John Roe',
    'Sensitive question': 'private answer',
    id: 'resp-1',
  }

  it('finds the deal fields from question wording, with no map', () => {
    const m = mapPayload(FORM, {})
    expect(m).toMatchObject({
      company_name: 'Acme Robotics', company_url: 'https://acme.example', founder_name: 'Jane Doe',
      founder_email: 'jane@acme.example', pitch: 'Robots for warehouses.', referrer_name: 'John Roe', external_id: 'resp-1',
    })
    expect(guessKey(Object.keys(FORM), 'company_name')).toBe("What's the name of your company? ")
  })

  it('reads a question title holding dots as a key, ignoring case and spacing', () => {
    expect(getPath(FORM, 'Company website (e.g. acme.example).')).toBe('https://acme.example')
    expect(getPath(FORM, "what's the name of your company?")).toBe('Acme Robotics')
    expect(getPath({ a: { b: [{ c: 1 }] } }, 'a.b[0].c')).toBe(1)
  })

  it('drops left-out questions before anything is stored', async () => {
    expect(stripExcluded(FORM, ['sensitive question'])).not.toHaveProperty('Sensitive question')
    const { admin, tables } = seed()
    const made = await createIntakeSource(admin, { fundId: 'f1', userId: 'u1' }, { name: 'Form', exclude: ['Sensitive question'] })
    if (!made.ok) throw new Error('not made')
    expect(made.value.source.exclude).toEqual(['Sensitive question'])
    const got = await receiveIntake(admin, made.value.token, FORM)
    expect(got.ok).toBe(true)
    const email = tables.inbound_emails[0]
    expect(JSON.stringify(email)).not.toContain('private answer')
    expect(email.raw_payload.Intake.keys).toContain('Sensitive question')
    // Changing the map alone keeps the left-out list.
    const upd = await updateIntakeSource(admin, 'f1', made.value.source.id, { fieldMap: { company_name: 'x' } })
    expect(upd.ok && upd.value.source.exclude).toEqual(['Sensitive question'])
  })
})

describe('intake webhook', () => {
  it('makes a deal from a post, owned by the member it names, and ignores a repeat', async () => {
    const { admin, tables } = seed()
    const made = await createIntakeSource(admin, { fundId: 'f1', userId: 'u1' }, { name: 'Report webhook', fieldMap: { company_name: 'company.name', company_url: 'company.website' } })
    expect(made.ok).toBe(true)
    const token = made.ok ? made.value.token : ''
    // Only the hash is stored.
    expect(JSON.stringify(tables.deal_intake_sources)).not.toContain(token)

    const got = await receiveIntake(admin, token, REPORT)
    expect(got.ok && !('duplicate' in got.value && got.value.duplicate)).toBe(true)
    if (!got.ok || ('duplicate' in got.value && got.value.duplicate)) throw new Error('not received')
    const out = await processIntakeEvent(admin, got.value as any)
    expect(out.ok).toBe(true)
    const deal = tables.inbound_deals[0]
    expect(deal).toMatchObject({ company_name: 'Acme Robotics', founder_email: 'jane@acme.example', owner_user_id: 'u2' })
    expect(tables.inbound_emails[0].raw_payload.Attachments[0].Name).toBe('source-report.txt')
    expect(tables.deal_intake_events[0]).toMatchObject({ status: 'created', deal_id: deal.id })

    const again = await receiveIntake(admin, token, REPORT)
    expect(again.ok && 'duplicate' in again.value && again.value.duplicate).toBe(true)
    expect(tables.inbound_deals).toHaveLength(1)
  })

  it('stops taking posts when switched off or rotated', async () => {
    const { admin } = seed()
    const made = await createIntakeSource(admin, { fundId: 'f1', userId: 'u1' }, { name: 'Form' })
    if (!made.ok) throw new Error('not made')
    await updateIntakeSource(admin, 'f1', made.value.source.id, { active: false })
    expect((await receiveIntake(admin, made.value.token, { company: 'Acme' })).ok).toBe(false)
    await updateIntakeSource(admin, 'f1', made.value.source.id, { active: true })
    const rotated = await rotateIntakeToken(admin, 'f1', made.value.source.id)
    expect((await receiveIntake(admin, made.value.token, { company: 'Acme' })).ok).toBe(false)
    expect(rotated.ok && (await receiveIntake(admin, rotated.value.token, { company: 'Acme' })).ok).toBe(true)
  })

  it('is managed over MCP by admins, and returns the URL once', async () => {
    const { admin } = seed()
    const ctx = { admin, fundId: 'f1', portfolioGroup: '', userId: 'u1', access: { fundId: 'f1', userId: 'u1', role: 'admin', vehicles: { all: true, ids: [] } } } as any
    expect(adminOnlyToolLabel('deals_intake_source_save', {})).toBeTruthy()
    const made = await DEALS_HANDLERS.deals_intake_source_save(ctx, { name: 'Report webhook', default_owner: 'u2@fund.example' }) as any
    expect(made.url).toMatch(/^https:\/\/app\.example\/api\/public\/intake\//)
    const list = await DEALS_HANDLERS.deals_intake_sources(ctx, {}) as any
    expect(list.sources[0]).toMatchObject({ name: 'Report webhook', active: true, default_owner_user_id: 'u2' })
    expect(JSON.stringify(list)).not.toContain(made.url.split('/').pop())
    const off = await DEALS_HANDLERS.deals_intake_source_save(ctx, { source: 'report webhook', active: false }) as any
    expect(off.source.active).toBe(false)
  })
})
