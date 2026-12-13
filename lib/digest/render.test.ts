import { describe, expect, it } from 'vitest'
import { approvalBlockId, digestEmailHtml, digestEmailSubject, digestPlainText, digestSlackMessage, slackEscape } from './render'
import type { MemberDigest } from './content'

const meta = { fundName: 'Example Fund', siteUrl: 'https://app.example' }

const digest: MemberDigest = {
  period: 'weekly',
  since: '2026-10-01',
  events: ['approvals', 'company_updates', 'unusual_values', 'team_notes', 'company_news', 'close_status', 'deadlines'],
  approvals: {
    items: [
      { id: '11111111-1111-4111-8111-111111111111', summary: 'Post entry <draft>', actionType: 'agent_tool_call', createdAt: '', stagedBy: 'Jane Doe', confirmInApp: false },
      { id: '22222222-2222-4222-8222-222222222222', summary: 'Publish notices', actionType: 'publish_call_notices', createdAt: '', stagedBy: null, confirmInApp: true },
    ],
    more: false,
  },
  companyUpdates: [{ companyId: 'c1', company: 'Acme', subject: 'Q3 <update>', receivedAt: '2026-10-05', figures: ['MRR 150,000'] }],
  unusualValues: [{ companyId: 'c1', company: 'Acme', metric: 'MRR', reason: 'Ten times the last value' }],
  teamNotes: [{ company: 'Acme', author: 'Jane Doe', text: '<script>x</script>', createdAt: '' }],
  companyNews: [{ companyId: 'c1', company: 'Acme', title: 'Acme launches', url: 'https://news.example/a', topic: 'product' }],
  closeStatus: { quarterEnd: '2026-09-30', label: 'Q3 2026', items: [{ vehicleId: 'v1', entity: 'Example Fund I', close: 'late', review: 'none', openChecks: 2, lpReportingDue: '2026-11-14' }] },
  deadlines: [{ source: 'compliance', title: 'Form D amendment', detail: null, dueDate: '2026-10-10', state: 'overdue', link: '/compliance' }],
}

describe('digest email', () => {
  it('escapes member-written text and links back to the app', () => {
    const html = digestEmailHtml(digest, meta)
    expect(html).toContain('Q3 &lt;update&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('https://app.example/review')
    expect(html).toContain('https://app.example/pending-actions')
    expect(html).toContain('https://news.example/a')
    expect(html).toContain('Q3 2026 close late, 2 review checks open, LP reporting due 2026-11-14')
    expect(digestEmailSubject('Example Fund', digest)).toBe('Example Fund: your week (2 to approve, 1 update, 1 deadline, 1 to review, 1 news)')
  })

  it('leaves out sections the member did not pick', () => {
    const html = digestEmailHtml({ ...digest, events: ['company_news'] }, meta)
    expect(html).not.toContain('Changes waiting for approval')
    expect(html).toContain('Company news')
  })
})

describe('digest in Slack', () => {
  it('escapes mrkdwn and gives each change its own buttons when allowed', () => {
    const msg = digestSlackMessage(digest, meta, { approvalButtons: true })
    const json = JSON.stringify(msg.blocks)
    expect(json).toContain('Post entry &lt;draft&gt;')
    expect(json).not.toContain('<script>')
    const actions = (msg.blocks as any[]).filter(b => b.type === 'actions')
    const first = actions.find(b => b.block_id === approvalBlockId('11111111-1111-4111-8111-111111111111'))
    expect(first.elements.map((e: any) => e.action_id)).toEqual(['approve', 'reject', 'open'])
    // Publishing to LPs: approved only in the app.
    const second = actions.find(b => b.block_id === approvalBlockId('22222222-2222-4222-8222-222222222222'))
    expect(second.elements.map((e: any) => e.action_id)).toEqual(['open'])
    expect(msg.blocks.length).toBeLessThanOrEqual(50)
  })

  it('shows no decision buttons when the fund has not turned Slack approvals on', () => {
    const msg = digestSlackMessage(digest, meta, { approvalButtons: false })
    expect(JSON.stringify(msg.blocks)).not.toContain('"action_id":"approve"')
  })

  it('stays under Slack\'s 50-block limit with a long queue', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, summary: `Change ${i}`, actionType: 'x', createdAt: '', stagedBy: null, confirmInApp: false,
    }))
    const msg = digestSlackMessage({ ...digest, approvals: { items: many, more: true } }, meta, { approvalButtons: true })
    expect(msg.blocks.length).toBeLessThanOrEqual(50)
  })

  it('escapes only what Slack treats as markup', () => {
    expect(slackEscape('a & b <c> *d*')).toBe('a &amp; b &lt;c&gt; *d*')
  })

  it('has a plain-text fallback', () => {
    expect(digestPlainText(digest, meta)).toContain('Changes waiting for approval')
  })
})
