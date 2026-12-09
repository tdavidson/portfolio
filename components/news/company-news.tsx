'use client'

// A company's News section: dated items found on the web, each with its source. Shown only when the
// fund has company news on.

import { useEffect, useState } from 'react'
import { NewsList, dismissNewsItem } from './news-list'
import type { NewsItem } from '@/lib/companies/news-format'

export function CompanyNews({ companyId, canDismiss }: { companyId: string; canDismiss: boolean }) {
  const [state, setState] = useState<{ enabled: boolean; website: string | null; excluded: boolean; items: NewsItem[] } | null>(null)

  useEffect(() => {
    let live = true
    void fetch(`/api/companies/${companyId}/news`).then(r => (r.ok ? r.json() : null)).then(d => { if (live) setState(d) })
    return () => { live = false }
  }, [companyId])

  if (!state?.enabled) return null
  return (
    <div className="mt-6">
      <h3 className="text-base font-medium text-muted-foreground mb-2">News</h3>
      {state.excluded ? (
        <p className="text-sm text-muted-foreground">This company is left out of company news.</p>
      ) : !state.website ? (
        <p className="text-sm text-muted-foreground">Add the company&apos;s website (Edit) to follow its news.</p>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No news found yet. News is looked up once a week.</p>
      ) : (
        <NewsList items={state.items} onDismiss={canDismiss ? async id => {
          if (await dismissNewsItem(id)) setState(s => (s ? { ...s, items: s.items.filter(i => i.id !== id) } : s))
        } : undefined} />
      )}
    </div>
  )
}
