import { describe, expect, it } from 'vitest'
import { readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { PAGE_LOADERS, matchPattern } from '@/lib/pages/registry'

import { ROUTES, SECTION_SLUGS } from './route-table'

/**
 * The demo's route table against the app. route-table.ts is data — no page component is
 * imported — so a page added to the app without a demo route, or a loader without a route to
 * show its data, fails here rather than silently rendering "not in the demo".
 */
const APP_DIR = path.resolve(__dirname, '..', 'app', '(app)')
const patterns = ROUTES.map(r => r.pattern)

/** Pages the demo deliberately leaves out: admin-only, redirects, or flows that need a signed-in user. */
const NOT_IN_DEMO: Record<string, string> = {
  'accounting/[[...rest]]': 'redirect to /funds',
  'funds/group/[groupId]': 'entity groups are a per-fund setting the demo dataset does not define',
  'companies': 'redirect to /dashboard',
  'lps/live': 'redirect to /lps',
  'records': 'redirect to /audit',
  'lps/preview': 'admin only',
  'lps/reconciliation': "administrator reconciliation status: the demo fund has no administrator to check",
  'pending-actions': 'redirect to /dashboard',
  'usage': 'admin only',
  'getting-started': 'the setup checklist for a new fund — the demo fund is already set up',
  'entities/[id]/documents': 'an entity\'s uploaded governing documents — the demo fund has none to show',
  'updates': 'admin only',
  'wallets': 'wallet accounts read live chain history; the demo dataset has no wallets to show',
  'valuation-support': 'the support pack is built live from a fund\'s marks and update files; the demo dataset is not recorded for it',
  'diligence/analytics': 'admin only',
  'settings/memo-agent/defaults': 'admin only',
  'settings/memo-agent/schemas': 'admin only',
  'settings/memo-agent/schemas/[name]': 'admin only',
  'settings/memo-agent/style-anchors': 'admin only',
  'settings/memo-agent/style-anchors/[id]': 'admin only',
  'manco/[[...rest]]': 'redirect into /funds',
  'settings/checklists': 'checklist templates: the demo viewer is read-only and the recorded data has none',
}

function pages(dir = APP_DIR, prefix = ''): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...pages(full, prefix ? `${prefix}/${name}` : name))
    else if (name === 'page.tsx' && prefix) out.push(prefix)
  }
  return out
}

/** `companies/[id]` → `/companies/:id`; catch-alls have no demo route. */
const toPattern = (key: string) => '/' + key.replace(/\[\.\.\.[^\]]+\]|\[\[\.\.\.[^\]]+\]\]/g, '*').replace(/\[([^\]]+)\]/g, ':$1')

describe('demo widget route table', () => {
  it('finds the pages at all', () => {
    expect(pages().length).toBeGreaterThan(40)
    expect(patterns.length).toBeGreaterThan(30)
  })

  it('serves every page under app/(app) or names why not', () => {
    const missing = pages().filter(key => {
      if (NOT_IN_DEMO[key]) return false
      const pattern = toPattern(key)
      // /funds/[id]/<slug> pages are one route with the slug as a param, walked for each slug in
      // SECTION_SLUGS: a slug missing there is a page the site never builds.
      const slug = pattern.match(/^\/funds\/:id\/([a-z-]+)$/)?.[1]
      if (slug) return !patterns.includes('/funds/:id/:slug') || !SECTION_SLUGS.includes(slug)
      // /funds/[id] is /funds/:x (section or entity).
      if (pattern === '/funds/:id') return !patterns.includes('/funds/:x')
      return !patterns.includes(pattern)
    })
    expect(missing, `pages without a demo route (add to demo-widget/routes.tsx or to NOT_IN_DEMO here):\n  ${missing.join('\n  ')}`).toEqual([])
  })

  it('has no entries in NOT_IN_DEMO for pages that no longer exist', () => {
    const stale = Object.keys(NOT_IN_DEMO).filter(key => !existsSync(path.join(APP_DIR, key, 'page.tsx')))
    expect(stale).toEqual([])
  })

  it('has a route for every registered page loader', () => {
    const unrouted = Object.keys(PAGE_LOADERS).filter(pattern => !patterns.includes(pattern))
    expect(unrouted).toEqual([])
  })

  it('matches patterns the way the widget does', () => {
    expect(matchPattern('/companies/:id', '/companies/abc')).toEqual({ id: 'abc' })
    expect(matchPattern('/companies/:id', '/deals/abc')).toBeNull()
    expect(matchPattern('/diligence/:id/drafts/:draftId', '/diligence/a/drafts/b?x=1')).toEqual({ id: 'a', draftId: 'b' })
  })
})
