'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Loader2, Check, AlertTriangle } from 'lucide-react'
import { useCurrency, formatCurrencyPrice } from '@/components/currency-context'
import { useLedgerFetch, useVehicleBase } from '@/components/accounting-vehicle'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'

interface LedgerRow { lpEntityId: string; name: string; ending: number }

/** The last quarter-end on or before today, YYYY-MM-DD. */
function lastQuarterEnd(today = new Date()): string {
  const y = today.getFullYear()
  const m = today.getMonth() + 1
  const q = Math.floor((m - 1) / 3) * 3 // months completed before this quarter
  const end = q === 0 ? new Date(Date.UTC(y - 1, 12, 0)) : new Date(Date.UTC(y, q, 0))
  return end.toISOString().slice(0, 10)
}

const TOLERANCE = 0.01

/**
 * Each partner's ending capital as the administrator states it, against the books at a period end.
 * The quick check runs here; "Save as a review" runs the same figures through Statement review, so
 * the tie-out is kept, its breaks get likely causes, and it counts toward the quarter's
 * reconciliation status.
 */
export function ReconciliationPanel() {
  const currency = useCurrency()
  const fmt = (v: number) => formatCurrencyPrice(v, currency)
  const [periodEnd, setPeriodEnd] = useState(lastQuarterEnd)
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [adminInput, setAdminInput] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<{ error: number; warning: number } | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const lf = useLedgerFetch()
  const base = useVehicleBase()

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) return
    setLoading(true)
    setChecked(false)
    setSaved(null)
    lf(`/api/accounting/capital-accounts?preset=itd&asOf=${periodEnd}`)
      .then(r => (r.ok ? r.json() : { rows: [] }))
      .then(d => setRows(d.rows ?? []))
      .finally(() => setLoading(false))
  }, [lf, periodEnd])

  const stated = useMemo(() => {
    const out = new Map<string, number>()
    for (const [id, val] of Object.entries(adminInput)) {
      const n = parseFloat(val)
      if (!isNaN(n)) out.set(id, n)
    }
    return out
  }, [adminInput])

  async function loadSnapshot() {
    // Prefill the administrator's figures from the LP snapshot already in the platform.
    const res = await lf('/api/accounting/reconciliation')
    if (!res.ok) return
    const { snapshot } = await res.json()
    const next: Record<string, string> = {}
    for (const [id, fig] of Object.entries(snapshot ?? {})) {
      const f = fig as { contributions?: number; distributions?: number }
      next[id] = String((f.contributions ?? 0) + (f.distributions ?? 0))
    }
    setAdminInput(next)
    setChecked(false)
  }

  async function saveReview() {
    setSaving(true)
    setSaveError(null)
    const partners = rows
      .filter(r => stated.has(r.lpEntityId))
      .map(r => ({ externalId: r.lpEntityId, lpEntityId: r.lpEntityId, name: r.name, ending: stated.get(r.lpEntityId)! }))
    const res = await lf('/api/accounting/statement-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: 'package',
        package: { period_end: periodEnd, source: 'administrator', documents: [{ name: 'Capital accounts reconciliation', kind: 'typed' }], partners },
      }),
    })
    const body = await res.json().catch(() => ({}))
    if (res.ok) setSaved({ error: body?.counts?.error ?? 0, warning: body?.counts?.warning ?? 0 })
    else setSaveError(body?.error ?? 'The review could not be saved.')
    setSaving(false)
  }

  const lines = rows.map(r => {
    const admin = stated.get(r.lpEntityId)
    const delta = admin == null ? null : Math.round((admin - r.ending) * 100) / 100
    return { ...r, admin, delta, tiesOut: delta != null && Math.abs(delta) <= TOLERANCE }
  })
  const compared = lines.filter(l => l.delta != null)
  const allTieOut = compared.length > 0 && compared.every(l => l.tiesOut)
  const maxAbsDelta = compared.reduce((m, l) => Math.max(m, Math.abs(l.delta!)), 0)
  const notStated = rows.length - compared.length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">Administrator's figures as of</span>
          <input
            type="date"
            value={periodEnd}
            onChange={e => setPeriodEnd(e.target.value)}
            className="border rounded-md px-2 py-1 text-sm bg-transparent tabular-nums"
          />
        </label>
        <p className="text-sm text-muted-foreground max-w-xl">
          Type each partner's ending capital from the administrator's statements, or load it from the LP snapshot.
          The books column is each partner's capital through the same date.
        </p>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
      ) : rows.length === 0 ? (
        <EmptyState>
          No capital accounts in the books at this date. Import opening balances and post a period first.
        </EmptyState>
      ) : (
        <>
          {checked && compared.length > 0 && (
            <div className={`rounded-card border p-3 flex flex-wrap items-center gap-2 text-sm ${allTieOut ? 'border-success/40 bg-success/10 text-success' : 'border-warning/40 bg-warning/10 text-warning'}`}>
              {allTieOut ? <Check className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
              {allTieOut
                ? `Ties out: every partner you entered matches the books to the cent.`
                : `Does not tie out: the largest difference is ${fmt(maxAbsDelta)}.`}
              {notStated > 0 && <span className="text-muted-foreground">{notStated} partner{notStated === 1 ? '' : 's'} not entered.</span>}
            </div>
          )}

          <div className="border rounded-lg overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">LP</th>
                  <th className="text-right px-3 py-2 font-medium">Books ending</th>
                  <th className="text-right px-3 py-2 font-medium">Administrator ending</th>
                  <th className="text-right px-3 py-2 font-medium">Difference</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {lines.map(l => (
                  <tr key={l.lpEntityId} className="border-b last:border-b-0">
                    <td className="px-3 py-2">{l.name}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmt(l.ending)}</td>
                    <td className="px-3 py-2 text-right">
                      <input
                        type="number"
                        step="0.01"
                        value={adminInput[l.lpEntityId] ?? ''}
                        onChange={e => { setAdminInput(prev => ({ ...prev, [l.lpEntityId]: e.target.value })); setSaved(null) }}
                        placeholder="0.00"
                        className="border rounded px-1.5 py-0.5 text-sm text-right w-32 tabular-nums bg-transparent"
                      />
                    </td>
                    <td className={`px-3 py-2 text-right tabular-nums ${checked && l.delta != null && !l.tiesOut ? 'text-warning' : ''}`}>
                      {checked && l.delta != null ? fmt(l.delta) : '—'}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {checked && l.delta != null && (l.tiesOut ? <Check className="h-4 w-4 text-success inline" /> : <AlertTriangle className="h-4 w-4 text-warning inline" />)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => setChecked(true)} disabled={compared.length === 0}>Reconcile</Button>
            <Button variant="outline" onClick={saveReview} disabled={saving || compared.length === 0}>
              {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Save as a review
            </Button>
            <Button variant="ghost" onClick={loadSnapshot}>Load from LP snapshot</Button>
          </div>

          {saved && (
            <p className="text-sm">
              Saved as the statement review for {periodEnd}
              {saved.error || saved.warning
                ? `, with ${saved.error} error${saved.error === 1 ? '' : 's'} and ${saved.warning} warning${saved.warning === 1 ? '' : 's'} to work through.`
                : ', with nothing above materiality.'}{' '}
              {base && <Link href={`${base}/review`} className="underline underline-offset-4 hover:text-muted-foreground">Open the review</Link>}
            </p>
          )}
          {saveError && <p className="text-sm text-destructive">{saveError}</p>}
        </>
      )}
    </div>
  )
}
