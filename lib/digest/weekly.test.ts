import { describe, expect, it } from 'vitest'
import { digestHtml, digestSubject, isEmptyDigest, largestMoves, type DigestContent } from './weekly'

const names = { company: new Map([['c1', 'Acme'], ['c2', 'Northwind']]), metric: new Map([['m1', 'MRR'], ['m2', 'Cash'], ['m3', 'Headcount']]) }
const row = (o: Partial<any>) => ({ company_id: 'c1', metric_id: 'm1', period_label: 'Q2 2026', period_year: 2026, period_quarter: 2, period_month: null, value_number: 100, created_at: '2026-07-01T00:00:00Z', ...o })

describe('weekly digest', () => {
  it('ranks the largest moves recorded this week against the previous period', () => {
    const moves = largestMoves([
      row({ metric_id: 'm1', period_label: 'Q2 2026', value_number: 100_000 }),
      row({ metric_id: 'm1', period_label: 'Q3 2026', period_quarter: 3, value_number: 150_000, created_at: '2026-10-05T00:00:00Z' }),
      row({ company_id: 'c2', metric_id: 'm2', period_label: 'Q2 2026', value_number: 1_000_000 }),
      row({ company_id: 'c2', metric_id: 'm2', period_label: 'Q3 2026', period_quarter: 3, value_number: 400_000, created_at: '2026-10-06T00:00:00Z' }),
      // Recorded before the week: not a move this week.
      row({ metric_id: 'm3', period_label: 'Q2 2026', value_number: 10 }),
      row({ metric_id: 'm3', period_label: 'Q3 2026', period_quarter: 3, value_number: 30, created_at: '2026-09-01T00:00:00Z' }),
    ], '2026-10-01T00:00:00Z', names)
    expect(moves.map(m => [m.company, m.metric, Math.round(m.changePct)])).toEqual([['Northwind', 'Cash', -60], ['Acme', 'MRR', 50]])
  })

  it('skips a move from zero', () => {
    expect(largestMoves([
      row({ value_number: 0 }),
      row({ period_label: 'Q3 2026', period_quarter: 3, value_number: 50, created_at: '2026-10-05T00:00:00Z' }),
    ], '2026-10-01T00:00:00Z', names)).toEqual([])
  })

  it('knows an empty week', () => {
    const empty: DigestContent = { since: '2026-10-01', updates: [], moves: [], reviews: [], notes: [], news: [] }
    expect(isEmptyDigest(empty)).toBe(true)
    expect(isEmptyDigest({ ...empty, notes: [{ company: null, author: 'Jane Doe', text: 'Hi', createdAt: '' }] })).toBe(false)
  })

  it('escapes member-written text and links back to the app', () => {
    const d: DigestContent = {
      since: '2026-10-01',
      updates: [{ companyId: 'c1', company: 'Acme', subject: 'Q3 <update>', receivedAt: '2026-10-05', figures: ['MRR 150,000'] }],
      moves: [], reviews: [{ companyId: 'c1', company: 'Acme', metric: 'MRR', reason: 'Ten times the last value' }],
      notes: [{ company: 'Acme', author: 'Jane Doe', text: '<script>x</script>', createdAt: '' }],
      news: [{ companyId: 'c1', company: 'Acme', title: 'Acme launches', url: 'https://news.example/a', topic: 'product' }],
    }
    const html = digestHtml(d, { fundName: 'Example Fund', siteUrl: 'https://app.example' })
    expect(html).toContain('Q3 &lt;update&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('https://app.example/review')
    expect(html).toContain('https://news.example/a')
    expect(digestSubject('Example Fund', d)).toBe('Example Fund: your week (1 update, 1 to review, 1 news)')
  })
})
