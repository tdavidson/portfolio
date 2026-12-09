'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Completeness, CellStatus } from '@/lib/requests/completeness'

const CELL: Record<CellStatus, { label: string; className: string; hint: string }> = {
  received: { label: '✓', className: 'bg-success-subtle text-success', hint: 'Received' },
  review: { label: '?', className: 'bg-warning-subtle text-warning', hint: 'Waiting in Review' },
  missing: { label: '–', className: 'bg-muted text-muted-foreground', hint: 'Missing' },
}

/**
 * Which metrics each company has sent for a quarter (docs/spec/portfolio-monitoring.md §2). A cell
 * links to the email its value came from. `onRequest` (admins) starts a request to the companies
 * picked here.
 */
export function CompletenessGrid({ periods, onRequest }: {
  periods: { year: number; quarter: number; label: string }[]
  onRequest?: (companyIds: string[]) => void
}) {
  const [idx, setIdx] = useState(0)
  const [data, setData] = useState<Completeness | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [onlyGaps, setOnlyGaps] = useState(true)
  const period = periods[idx]

  useEffect(() => {
    if (!period) return
    let live = true
    setData(null)
    setError(null)
    fetch(`/api/requests/completeness?year=${period.year}&quarter=${period.quarter}`)
      .then(async r => {
        const body = await r.json().catch(() => ({}))
        if (!live) return
        if (r.ok) setData(body as Completeness)
        else setError((body as { error?: string }).error ?? 'Could not load the grid.')
      })
      .catch(() => live && setError('Could not load the grid.'))
    return () => { live = false }
  }, [period])

  if (!period) return null
  const rows = (data?.rows ?? []).filter(r => r.cells.length > 0 && (!onlyGaps || r.missing > 0))
  const withGaps = (data?.rows ?? []).filter(r => r.missing > 0)

  return (
    <div className="rounded-card border bg-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">What each company has sent</h2>
          <p className="text-xs text-muted-foreground">Metrics received, waiting in Review, or missing for the quarter.</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="h-8 rounded-md border border-input bg-transparent px-2 text-sm"
            value={idx}
            onChange={e => setIdx(Number(e.target.value))}
            aria-label="Quarter"
          >
            {periods.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
          </select>
          <label className="flex items-center gap-1.5 text-sm">
            <input type="checkbox" className="rounded border-input" checked={onlyGaps} onChange={e => setOnlyGaps(e.target.checked)} />
            Only gaps
          </label>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {!data && !error && <div className="flex justify-center py-6"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>}

      {data && rows.length === 0 && (
        <p className="text-sm text-muted-foreground py-2">
          {onlyGaps ? `Every company with metrics has sent them all for ${data.period}.` : 'No companies with metrics yet.'}
        </p>
      )}

      {data && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="text-left font-medium pr-3 py-1 sticky left-0 bg-card">Company</th>
                {data.metrics.map(m => <th key={m} className="font-medium px-1 py-1 whitespace-nowrap">{m}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const byMetric = new Map(r.cells.map(c => [c.metric, c]))
                return (
                  <tr key={r.companyId} className="border-t">
                    <td className="pr-3 py-1 sticky left-0 bg-card">
                      <Link href={`/companies/${r.companyId}`} className="font-medium hover:underline">{r.company}</Link>
                      {r.reportingContacts === 0 && <span className="block text-sm text-warning">No reporting contact</span>}
                    </td>
                    {data.metrics.map(m => {
                      const c = byMetric.get(m)
                      if (!c) return <td key={m} className="px-1 py-1" />
                      const style = CELL[c.status]
                      const chip = (
                        <span title={`${m}: ${style.hint}`} className={`inline-flex h-6 w-6 items-center justify-center rounded-md text-xs ${style.className}`}>
                          {style.label}
                        </span>
                      )
                      return (
                        <td key={m} className="px-1 py-1 text-center">
                          {c.sourceEmailId ? <Link href={`/emails/${c.sourceEmailId}`}>{chip}</Link> : chip}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {onRequest && withGaps.length > 0 && (
        <Button size="sm" variant="outline" onClick={() => onRequest(withGaps.map(r => r.companyId))}>
          Request from the {withGaps.length} compan{withGaps.length === 1 ? 'y' : 'ies'} with gaps
        </Button>
      )}
    </div>
  )
}
