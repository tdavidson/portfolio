'use client'

// Company news items (lib/companies/news.ts), each with its source; shared by the company page and
// the Portfolio page's "This week" panel.

import Link from 'next/link'
import { ExternalLink, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { TOPIC_LABEL, type NewsItem } from '@/lib/companies/news-format'

export function NewsList({ items, showCompany, onDismiss }: {
  items: NewsItem[]
  showCompany?: boolean
  onDismiss?: (id: string) => void
}) {
  return (
    <ul className="space-y-2">
      {items.map(i => (
        <li key={i.id} className="flex items-start gap-2 text-sm">
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {showCompany && i.company && <Link href={`/companies/${i.companyId}`} className="font-medium hover:underline">{i.company}</Link>}
              <a href={i.url} target="_blank" rel="noopener noreferrer" className="hover:underline inline-flex items-center gap-1">
                {i.title}<ExternalLink className="h-3 w-3 shrink-0" />
              </a>
              <Badge variant={i.topic === 'risk' ? 'destructive' : 'outline'}>{TOPIC_LABEL[i.topic]}</Badge>
            </div>
            {i.summary && <p className="text-muted-foreground">{i.summary}</p>}
            <p className="text-xs text-muted-foreground">{[i.publisher, i.publishedOn].filter(Boolean).join(' · ')}</p>
          </div>
          {onDismiss && (
            <button type="button" aria-label="Dismiss for everyone" title="Dismiss for everyone" onClick={() => onDismiss(i.id)}
              className="text-muted-foreground hover:text-foreground mt-0.5">
              <X className="h-4 w-4" />
            </button>
          )}
        </li>
      ))}
    </ul>
  )
}

export async function dismissNewsItem(id: string): Promise<boolean> {
  const res = await fetch(`/api/portfolio/news/${id}`, { method: 'DELETE' })
  return res.ok
}
