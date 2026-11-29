'use client'

// Funds → LPs → Reconciliation: every vehicle's administrator review for one quarter-end, in one
// table. Reads /api/accounting/reconciliation/status; each row opens the vehicle's Statement review.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { Switch } from '@/components/ui/switch'
import type { ReconciliationStatus, ReconState } from '@/lib/statement-review/status'

const STATE: Record<ReconState, { label: string; cls: string }> = {
  signed_off: { label: 'Signed off', cls: 'bg-success-subtle text-success' },
  ready: { label: 'Ready to sign off', cls: 'bg-info-subtle text-info' },
  open: { label: 'Breaks open', cls: 'bg-warning-subtle text-warning' },
  figures_in: { label: 'Figures in, not reviewed', cls: 'bg-muted text-foreground' },
  missing: { label: 'Waiting on the administrator', cls: 'bg-muted text-muted-foreground' },
  not_expected: { label: 'No administrator', cls: 'text-muted-foreground' },
}

const NEXT: Record<ReconState, string> = {
  signed_off: 'View review',
  ready: 'Sign off',
  open: 'Work the breaks',
  figures_in: 'Run the review',
  missing: 'Bring in figures',
  not_expected: 'Open',
}

export function ReconciliationView() {
  const [data, setData] = useState<ReconciliationStatus | null>(null)
  const [quarterEnd, setQuarterEnd] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async (q: string | null) => {
    setLoading(true); setError(null)
    const res = await fetch(`/api/accounting/reconciliation/status${q ? `?quarter_end=${q}` : ''}`)
    const body = await res.json().catch(() => ({}))
    setLoading(false)
    if (!res.ok) { setError(body.error ?? 'Could not load the reconciliation status'); return }
    setData(body)
  }, [])
  useEffect(() => { load(quarterEnd) }, [load, quarterEnd])

  const rows = (data?.vehicles ?? []).filter(v => showAll || v.state !== 'not_expected')
  const s = data?.summary

  return (
    <div className="space-y-4 max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Reconciliation</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">
            Every vehicle&apos;s administrator, checked against your own books for the quarter. Open a vehicle to run its
            statement review, work the breaks and sign it off.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <Switch checked={showAll} onCheckedChange={setShowAll} aria-label="Show vehicles with no administrator" />
            All vehicles
          </label>
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm"
            aria-label="Quarter-end"
            value={data?.quarterEnd ?? ''}
            onChange={e => setQuarterEnd(e.target.value)}
          >
            {(data?.available ?? []).slice().reverse().map(q => <option key={q} value={q}>{q}</option>)}
          </select>
        </div>
      </div>

      {s && s.expected > 0 && (
        <p className="text-sm">
          <span className="font-medium">{data!.label}:</span>{' '}
          {s.signedOff} of {s.expected} signed off
          {s.ready ? `, ${s.ready} ready to sign off` : ''}
          {s.open ? `, ${s.open} with breaks open` : ''}
          {s.figuresIn ? `, ${s.figuresIn} not yet reviewed` : ''}
          {s.missing ? `, ${s.missing} waiting on the administrator` : ''}.
        </p>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
      {loading && !data ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading</div>
      ) : rows.length === 0 ? (
        <EmptyState>
          No vehicle names an outside administrator yet. Set the administrator in a vehicle&apos;s Edit vehicle dialog, or run a
          statement review, and it will show here.
        </EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-card border">
          <table className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr className="border-b">
                <th className="text-left font-normal px-3 py-2">Vehicle</th>
                <th className="text-left font-normal px-3 py-2">Administrator</th>
                <th className="text-left font-normal px-3 py-2">Status</th>
                <th className="text-right font-normal px-3 py-2">Open errors</th>
                <th className="text-right font-normal px-3 py-2">Open warnings</th>
                <th className="text-left font-normal px-3 py-2">LP reporting due</th>
                <th className="px-3 py-2"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(v => (
                <tr key={v.vehicleId} className="border-b last:border-0">
                  <td className="px-3 py-2 font-medium">{v.vehicle}{v.recordSource === 'admin' && <span className="ml-2 text-xs font-normal text-muted-foreground">reports administrator figures</span>}</td>
                  <td className="px-3 py-2 text-muted-foreground">{v.administrator ?? '—'}</td>
                  <td className="px-3 py-2"><span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${STATE[v.state].cls}`}>{STATE[v.state].label}</span></td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.review ? v.review.openErrors : '—'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{v.review ? v.review.openWarnings : '—'}</td>
                  <td className="px-3 py-2 tabular-nums">
                    {v.lpReportingDue ?? '—'}
                    {v.daysUntilLpReporting != null && v.state !== 'signed_off' && v.state !== 'not_expected' && (
                      <span className={`ml-2 text-xs ${v.daysUntilLpReporting < 0 ? 'text-destructive' : 'text-muted-foreground'}`}>
                        {v.daysUntilLpReporting < 0 ? `${-v.daysUntilLpReporting} days late` : `in ${v.daysUntilLpReporting} days`}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Link href={v.link} className="text-foreground underline underline-offset-4 whitespace-nowrap">{NEXT[v.state]}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
