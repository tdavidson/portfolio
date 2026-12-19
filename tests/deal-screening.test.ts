import { describe, expect, it, vi } from 'vitest'
import { memoryAdmin } from './helpers/memory-admin'

vi.mock('@/lib/cron/kick', () => ({ kickCron: vi.fn(async () => {}) }))

import { kickCron } from '@/lib/cron/kick'
import {
  loadDealScreen, queueDealScreen, resolveDealOwner, saveDealScreen, saveScreeningSkill, setDefaultDealOwner,
} from '@/lib/deals/screening/service'
import { DEALS_HANDLERS } from '@/lib/agent/deals-tools'
import { AGENT_TOOLS } from '@/lib/accounting/agent-tools'
import { adminOnlyToolLabel } from '@/lib/access/admin-only'
import { JOB_KINDS } from '@/lib/agent/jobs'

/**
 * The fund's screening skill runs on every new deal: queued on arrival (silently skipped without a
 * skill or a key), re-run on request, saved in one shape whoever ran it, and owned by the member
 * the deal came to.
 */

const SKILL = '---\nname: example-screen\ndescription: Example\n---\nScore it.'
const everyone = { fundId: 'f1', userId: 'u1', role: 'admin', vehicles: { all: true, ids: [] } } as any
const ctx = (admin: any) => ({ admin, fundId: 'f1', portfolioGroup: '', userId: 'u1', access: everyone })

function seed(opts: { key?: boolean; defaultOwner?: string | null } = {}) {
  return memoryAdmin({
    fund_settings: [{ fund_id: 'f1', claude_api_key_encrypted: opts.key === false ? null : 'enc', deal_default_owner_id: opts.defaultOwner ?? null, deal_thesis: 'Seed software.' }],
    fund_members: [{ id: 'm1', fund_id: 'f1', user_id: 'u1', role: 'admin' }, { id: 'm2', fund_id: 'f1', user_id: 'u2', role: 'member' }],
    inbound_deals: [{ id: 'd1', fund_id: 'f1', company_name: 'Acme', vehicle_id: null, status: 'new', created_at: '2026-01-01', screen_status: null }],
    deal_screening_skills: [],
    deal_screens: [],
  })
}

describe('deal screening', () => {
  it('saves each upload as the next version and uses the newest', async () => {
    const { admin, tables } = seed()
    const a = await saveScreeningSkill(admin as any, { fundId: 'f1', userId: 'u1' }, { skillMd: SKILL })
    const b = await saveScreeningSkill(admin as any, { fundId: 'f1', userId: 'u1' }, { skillMd: SKILL + '\nMore.' })
    expect(a.ok && a.value.version).toBe(1)
    expect(b.ok && b.value.version).toBe(2)
    expect(tables.deal_screening_skills.filter((r: any) => r.active).map((r: any) => r.version)).toEqual([2])
  })

  it('queues a new deal only when the fund has a skill and a key', async () => {
    const none = seed()
    const q0 = await queueDealScreen(none.admin as any, 'f1', 'd1', { door: 'automatic' })
    expect(q0.ok && q0.value.queued).toBe(false)

    const keyless = seed({ key: false })
    await saveScreeningSkill(keyless.admin as any, { fundId: 'f1', userId: 'u1' }, { skillMd: SKILL })
    const q1 = await queueDealScreen(keyless.admin as any, 'f1', 'd1', { door: 'automatic' })
    expect(q1.ok && q1.value.screen_status).toBe('skipped')
    // A person asking is told why.
    expect((await queueDealScreen(keyless.admin as any, 'f1', 'd1', { door: 'app' })).ok).toBe(false)

    const ready = seed()
    await saveScreeningSkill(ready.admin as any, { fundId: 'f1', userId: 'u1' }, { skillMd: SKILL })
    const q2 = await queueDealScreen(ready.admin as any, 'f1', 'd1', { door: 'automatic' })
    expect(q2.ok && q2.value.queued).toBe(true)
    expect(ready.tables.inbound_deals[0].screen_status).toBe('pending')
    expect(kickCron).toHaveBeenCalledWith('deal-screen')
  })

  it('does not re-screen a screened deal unless asked', async () => {
    const { admin, tables } = seed()
    await saveScreeningSkill(admin as any, { fundId: 'f1', userId: 'u1' }, { skillMd: SKILL })
    tables.inbound_deals[0].screen_status = 'done'
    const auto = await queueDealScreen(admin as any, 'f1', 'd1', { door: 'automatic' })
    expect(auto.ok && auto.value.queued).toBe(false)
    const asked = await queueDealScreen(admin as any, 'f1', 'd1', { door: 'app', requestedBy: 'u1', force: true })
    expect(asked.ok && asked.value.queued).toBe(true)
    expect(tables.inbound_deals[0]).toMatchObject({ screen_status: 'pending', screen_door: 'app', screen_requested_by: 'u1' })
  })

  it('records a screen on the deal and files its fit score', async () => {
    const { admin, tables } = seed()
    const out = await saveDealScreen(admin as any, 'f1', 'd1', {
      result: { verdict: 'advance', fitScore: 'strong', summary: 'Good.', reportMd: '# Report', fields: { team: 5 }, affinity: null },
      door: 'assistant', runBy: 'u1', runner: 'assistant', skill: null,
    })
    expect(out.ok).toBe(true)
    expect(tables.inbound_deals[0]).toMatchObject({ screen_status: 'done', thesis_fit_score: 'strong' })
    const state = await loadDealScreen(admin as any, 'f1', 'd1')
    expect(state?.screen).toMatchObject({ verdict: 'advance', fitScore: 'strong', door: 'assistant' })
  })

  it('gives the deal to the member it came to, else the default owner', async () => {
    const { admin } = seed({ defaultOwner: 'u2' })
    expect(await resolveDealOwner(admin as any, 'f1', 'u1')).toBe('u1')
    expect(await resolveDealOwner(admin as any, 'f1', null)).toBe('u2')
    // Someone outside the fund (a founder) is not an owner.
    expect(await resolveDealOwner(admin as any, 'f1', 'outsider')).toBe('u2')
    expect((await setDefaultDealOwner(admin as any, 'f1', 'outsider')).ok).toBe(false)
  })
})

describe('deal screening tools', () => {
  it('are registered, with a job kind and the admin setting held to admins', () => {
    const names = new Set(AGENT_TOOLS.map(t => t.name))
    for (const t of ['deals_screen', 'deals_screen_status', 'deals_screening_skill', 'deals_save_screen', 'deals_screening_skill_save']) {
      expect(names.has(t), t).toBe(true)
    }
    expect(JOB_KINDS.deal_screen).toBe('deals_screen_status')
    expect(adminOnlyToolLabel('deals_screening_skill_save', {})).toBeTruthy()
  })

  it('let an assistant read the skill and save its own screen', async () => {
    const { admin, tables } = seed({ key: false })
    admin.auth = { admin: { getUserById: async (id: string) => ({ data: { user: { email: `${id}@fund.example` } } }) } }
    const none = await DEALS_HANDLERS.deals_screening_skill(ctx(admin) as any, {}) as any
    expect(none.skill).toBeNull()
    await DEALS_HANDLERS.deals_screening_skill_save(ctx(admin) as any, { skill_md: SKILL, default_owner: 'u2@fund.example' })
    const read = await DEALS_HANDLERS.deals_screening_skill(ctx(admin) as any, {}) as any
    expect(read.skill.name).toBe('example-screen')
    expect(read.output_contract).toMatch(/verdict/)
    expect(read.default_owner_user_id).toBe('u2')

    await expect(DEALS_HANDLERS.deals_save_screen(ctx(admin) as any, { deal: 'd1', verdict: 'yes' })).rejects.toThrow(/verdict/)
    const saved = await DEALS_HANDLERS.deals_save_screen(ctx(admin) as any, { deal: 'd1', verdict: 'maybe', summary: 'Needs more.' }) as any
    expect(saved).toMatchObject({ verdict: 'maybe', fit_score: 'moderate' })
    expect(tables.deal_screens[0]).toMatchObject({ door: 'assistant', runner: 'assistant', skill_version: 1 })

    const status = await DEALS_HANDLERS.deals_screen_status(ctx(admin) as any, { deal: 'd1' }) as any
    expect(status.job.status).toBe('done')
    expect(status.screen.summary).toBe('Needs more.')
  })
})
