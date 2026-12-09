'use client'

// The Portfolio page's "This week" panel: one news line per company from the last seven days, the
// most important first. Hidden when company news is off or nothing was found.

import { useEffect, useState } from 'react'
import { NewsList, dismissNewsItem } from './news-list'
import type { NewsItem } from '@/lib/companies/news-format'

export function ThisWeekNews({ canDismiss }: { canDismiss: boolean }) {
  const [items, setItems] = useState<NewsItem[] | null>(null)
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    let live = true
    void fetch('/api/portfolio/news?days=7').then(r => (r.ok ? r.json() : null)).then(d => {
      if (live) setItems(d?.enabled ? d.highlights ?? [] : [])
    })
    return () => { live = false }
  }, [])

  if (!items || items.length === 0) return null
  const shown = showAll ? items : items.slice(0, 5)
  return (
    <div className="rounded-card border bg-card p-4 mb-4 max-w-page">
      <h2 className="text-base font-semibold mb-2">This week</h2>
      <NewsList items={shown} showCompany onDismiss={canDismiss ? async id => {
        if (await dismissNewsItem(id)) setItems(xs => (xs ?? []).filter(i => i.id !== id))
      } : undefined} />
      {items.length > 5 && (
        <button type="button" className="text-sm text-muted-foreground hover:text-foreground mt-2" onClick={() => setShowAll(v => !v)}>
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  )
}
