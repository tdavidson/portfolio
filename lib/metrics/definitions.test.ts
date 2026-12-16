import { describe, it, expect } from 'vitest'
import { createMetric, metricSlug, updateMetric } from './definitions'

describe('metricSlug', () => {
  it('matches the metric form', () => {
    expect(metricSlug('Net Burn')).toBe('net_burn')
    expect(metricSlug('  ARR ($)  ')).toBe('arr')
  })
})

describe('metric definition validation', () => {
  // Refusals happen before any query, so no client is needed.
  const admin = null as any
  it('refuses a create with no name or slug, or a bad value type', async () => {
    expect(await createMetric(admin, 'f1', 'c1', { slug: 'x' })).toMatchObject({ ok: false, status: 400 })
    expect(await createMetric(admin, 'f1', 'c1', { name: 'X' })).toMatchObject({ ok: false, status: 400 })
    expect(await createMetric(admin, 'f1', 'c1', { name: 'X', slug: 'x', value_type: 'money' })).toMatchObject({ ok: false, status: 400 })
  })
  it('refuses an edit to an empty name, a bad cadence, or nothing', async () => {
    const m = { id: 'm1', company_id: 'c1' }
    expect(await updateMetric(admin, m, { name: ' ' })).toMatchObject({ ok: false, status: 400 })
    expect(await updateMetric(admin, m, { reporting_cadence: 'weekly' })).toMatchObject({ ok: false, status: 400 })
    expect(await updateMetric(admin, m, {})).toMatchObject({ ok: false, status: 400, error: 'Nothing to change' })
  })
})
