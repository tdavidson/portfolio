'use client'

// Valuation support (lib/portfolio/valuation-support.ts): for an entity and a period end, what stands
// behind each holding's mark, the gaps an auditor would ask about, a pack to hand over, and a
// shortcut to ask the flagged companies for what is missing. At a quarter end, each company's method
// for the quarter (held at the last round or valued, lib/portfolio/valuations.ts) is chosen here,
// and a valued holding's memo and proposal are shown.

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ChevronDown, ChevronRight, Download, Loader2, Mail } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatCurrencyFull, useCurrency } from '@/components/currency-context'
import { askLines, FLAG_LABEL, methodText, type ValuationFlag, type ValuationSupport } from '@/lib/portfolio/valuation-support-rules'
import { isQuarterEnd, METHOD_LABEL, STATUS_LABEL, type ValuationChoice, type ValuationMethod } from '@/lib/portfolio/valuation-rules'

const SOURCE_LABEL: Record<string, string> = {
  nav_statement: 'NAV statement', nav: 'Manager NAV', price: 'Market price', round: 'Priced round', manual: 'Manual',
}

function lastQuarterEnd(): string {
  const d = new Date()
  const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1
  const q = Math.floor((m - 1) / 3)
  if (q === 0) return `${y - 1}-12-31`
  const end = q * 3
  return new Date(Date.UTC(y, end, 0)).toISOString().slice(0, 10)
}

const SELECT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

export default function ValuationSupportPage() {
  const currency = useCurrency()
  const formatCurrency = (v: number | null | undefined) => formatCurrencyFull(v, currency)
  const [vehicles, setVehicles] = useState<{ id: string; name: string }[]>([])
  const [vehicle, setVehicle] = useState('')
  const [periodEnd, setPeriodEnd] = useState(lastQuarterEnd)
  const [flaggedOnly, setFlaggedOnly] = useState(false)
  const [data, setData] = useState<ValuationSupport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [choices, setChoices] = useState<ValuationChoice[]>([])
  const [savingChoice, setSavingChoice] = useState<string | null>(null)
  const [choiceError, setChoiceError] = useState<string | null>(null)

  useEffect(() => {
    void fetch('/api/vehicles').then(r => (r.ok ? r.json() : [])).then(vs => setVehicles((vs ?? []).map((v: any) => ({ id: v.id, name: v.name }))))
  }, [])

  const query = useMemo(() => {
    const sp = new URLSearchParams({ period_end: periodEnd })
    if (vehicle) sp.set('vehicle', vehicle)
    return sp.toString()
  }, [vehicle, periodEnd])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/portfolio/valuation-support?${query}`)
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Valuation support could not be loaded.')
      setData(body)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Valuation support could not be loaded.')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [query])

  useEffect(() => { if (/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) void load() }, [load, periodEnd])

  // Each holding's method for the quarter (held at the last round or valued), only at a quarter end.
  const loadChoices = useCallback(async () => {
    if (!isQuarterEnd(periodEnd)) return
    const res = await fetch(`/api/portfolio/valuations?${query}`)
    const body = await res.json().catch(() => ({}))
    setChoices(res.ok ? (body.holdings ?? []) : [])
  }, [query, periodEnd])

  useEffect(() => { void loadChoices() }, [loadChoices])

  const choicesByCompany = useMemo(() => {
    const m = new Map<string, ValuationChoice[]>()
    for (const c of isQuarterEnd(periodEnd) ? choices : []) m.set(c.companyId, [...(m.get(c.companyId) ?? []), c])
    return m
  }, [choices, periodEnd])

  const setMethod = async (c: ValuationChoice, method: ValuationMethod) => {
    const key = `${c.companyId}:${c.vehicleId}`
    setSavingChoice(key)
    setChoiceError(null)
    try {
      const res = await fetch('/api/portfolio/valuations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company: c.companyId, vehicle: c.vehicle, period_end: periodEnd, method }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'The choice could not be saved.')
      await Promise.all([loadChoices(), load()])
    } catch (e) {
      setChoiceError(e instanceof Error ? e.message : 'The choice could not be saved.')
    } finally {
      setSavingChoice(null)
    }
  }

  const rows = useMemo(() => (data?.rows ?? []).filter(r => !flaggedOnly || r.flags.length > 0), [data, flaggedOnly])

  const askHref = useMemo(() => {
    const flagged = (data?.rows ?? []).filter(r => r.holdingType === 'company' && askLines([r]).length > 0)
    if (flagged.length === 0) return null
    const body = [
      'Hi {{companyName}} team,',
      '',
      `As part of our review for the period ending ${periodEnd}, could you send us the following?`,
      '',
      ...askLines(flagged).map(l => `- ${l}`),
      '',
      'Thank you.',
    ].join('\n')
    const sp = new URLSearchParams({
      companies: flagged.map(r => r.companyId).join(','),
      subject: `Information for our ${periodEnd} valuation review`,
      body,
    })
    return `/requests?${sp.toString()}`
  }, [data, periodEnd])

  const toggle = (id: string) => setOpen(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  return (
    <div className="p-4 md:py-8 md:pl-8 md:pr-4 w-full space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Valuation support</h1>
        <p className="text-sm text-muted-foreground mt-1">
          What stands behind each holding&apos;s mark at a period end: the mark and its basis, the latest figures the company
          reported, round documents on file, and the gaps an auditor would ask about.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="vs-entity">Entity</Label>
          <select id="vs-entity" value={vehicle} onChange={e => setVehicle(e.target.value)} className={SELECT}>
            <option value="">All entities</option>
            {vehicles.map(v => <option key={v.id} value={v.name}>{v.name}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="vs-period">Period end</Label>
          <Input id="vs-period" type="date" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} className="w-40" />
        </div>
        <label className="flex items-center gap-2 text-sm pb-2">
          <input type="checkbox" checked={flaggedOnly} onChange={e => setFlaggedOnly(e.target.checked)} />
          Only holdings with open questions
        </label>
        <div className="flex gap-2 ml-auto">
          {askHref && (
            <Button asChild variant="outline" size="sm">
              <Link href={askHref}><Mail className="h-4 w-4 mr-1" />Ask for what&apos;s missing</Link>
            </Button>
          )}
          <Button asChild size="sm" disabled={!data || data.rows.length === 0}>
            <a href={`/api/portfolio/valuation-support/pack?${query}`}><Download className="h-4 w-4 mr-1" />Download pack</a>
          </Button>
        </div>
      </div>

      {error && <p className="flex items-start gap-1.5 text-sm text-destructive"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{error}</p>}
      {choiceError && <p className="flex items-start gap-1.5 text-sm text-destructive"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{choiceError}</p>}
      {choicesByCompany.size > 0 && (
        <p className="text-sm text-muted-foreground">
          Each company is held at its last round unless you set it to be valued for this quarter. A valued holding is valued with the
          portfolio-company-valuation skill from Claude or the Analyst (comps, DCF and a calibration to the last round, plus a memo), and
          its mark waits for your approval before it posts.
        </p>
      )}

      {data && (
        <p className="text-sm text-muted-foreground">
          {data.periodStart} to {data.periodEnd} · {data.counts.holdings} holdings · {data.counts.flagged} with open questions
          {(Object.keys(data.counts.byFlag) as ValuationFlag[]).filter(f => data.counts.byFlag[f] > 0)
            .map(f => ` · ${data.counts.byFlag[f]} ${FLAG_LABEL[f].toLowerCase()}`).join('')}
        </p>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{data ? 'No holdings to show for this period.' : ''}</p>
      ) : (
        <div className="rounded-card border bg-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="p-2 w-6" />
                <th className="p-2">Holding</th>
                <th className="p-2 text-right">Cost</th>
                <th className="p-2 text-right">Fair value</th>
                <th className="p-2">Last mark</th>
                <th className="p-2">This quarter</th>
                <th className="p-2">Figures through</th>
                <th className="p-2">Round docs</th>
                <th className="p-2">Open questions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <Fragment key={r.companyId}>
                  <tr className="border-t align-top">
                    <td className="p-2">
                      <button type="button" aria-label={open.has(r.companyId) ? 'Hide details' : 'Show details'} onClick={() => toggle(r.companyId)}>
                        {open.has(r.companyId) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </button>
                    </td>
                    <td className="p-2"><Link href={`/companies/${r.companyId}`} className="font-medium hover:underline">{r.company}</Link></td>
                    <td className="p-2 text-right tabular-nums">{formatCurrency(r.cost)}</td>
                    <td className="p-2 text-right tabular-nums">{formatCurrency(r.fairValue)}</td>
                    <td className="p-2 whitespace-nowrap">
                      {r.lastMarkDate ?? 'None'}
                      {r.lastMarkSource && <span className="block text-xs text-muted-foreground">{SOURCE_LABEL[r.lastMarkSource]}</span>}
                    </td>
                    <td className="p-2">
                      {r.holdingType !== 'company' || !isQuarterEnd(periodEnd) ? (
                        <span className="text-muted-foreground">{methodText(r)}</span>
                      ) : (
                        <ul className="space-y-1">
                          {(choicesByCompany.get(r.companyId) ?? []).map(c => (
                            <li key={c.vehicleId}>
                              <select
                                aria-label={`How ${r.company} is carried in ${c.vehicle} this quarter`}
                                value={c.method}
                                disabled={savingChoice === `${c.companyId}:${c.vehicleId}` || c.status === 'staged' || c.status === 'applied'}
                                onChange={e => void setMethod(c, e.target.value as ValuationMethod)}
                                className="h-8 rounded-md border border-input bg-background px-2 text-sm"
                              >
                                {(['last_round', 'valued'] as const).map(m => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
                              </select>
                              {(choicesByCompany.get(r.companyId)?.length ?? 0) > 1 && <span className="ml-1 text-xs text-muted-foreground">{c.vehicle}</span>}
                              {c.status && <span className="block text-xs text-muted-foreground">{STATUS_LABEL[c.status]}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {r.holdingType === 'fund' ? (r.lastNavStatementDate ?? 'None') : r.holdingType === 'digital_asset' ? 'Not needed' : (r.latestFiguresDate ?? 'None')}
                    </td>
                    <td className="p-2 tabular-nums">{r.holdingType === 'company' ? r.roundDocuments.length : 'Not needed'}</td>
                    <td className="p-2">
                      {r.flags.length === 0
                        ? <span className="text-muted-foreground">None</span>
                        : <ul className="space-y-0.5">{r.flags.map(f => <li key={f} className="text-sm text-warning">{FLAG_LABEL[f]}</li>)}</ul>}
                    </td>
                  </tr>
                  {open.has(r.companyId) && (
                    <tr className="bg-muted/30">
                      <td />
                      <td colSpan={8} className="p-3 space-y-3">
                        {r.valuations.filter(v => v.method === 'valued').map(v => (
                          <div key={v.valuationId} className="rounded-card border bg-card p-3 space-y-2">
                            <p className="font-medium">
                              Valuation memo{v.vehicle ? ` · ${v.vehicle}` : ''}
                              {v.statusLabel && <span className="font-normal text-muted-foreground"> · {v.statusLabel}</span>}
                            </p>
                            {v.proposedValue != null && (
                              <p className="tabular-nums">
                                Proposed {formatCurrency(v.proposedValue)}
                                {v.rangeLow != null && v.rangeHigh != null && <> (range {formatCurrency(v.rangeLow)} to {formatCurrency(v.rangeHigh)})</>}
                                {v.weights && <span className="text-muted-foreground"> · {v.weights}</span>}
                              </p>
                            )}
                            <p className="text-muted-foreground">{v.workbook ? `Workbook: ${v.workbook.filename}` : 'No workbook saved.'}</p>
                            {v.memo
                              ? <div className="whitespace-pre-wrap max-h-96 overflow-y-auto border-t pt-2">{v.memo}</div>
                              : <p className="text-muted-foreground">No memo yet. Ask Claude or the Analyst to value it with the portfolio-company-valuation skill.</p>}
                          </div>
                        ))}
                        <div>
                          <p className="font-medium">Mark changes in the period</p>
                          {r.periodMarks.length === 0 ? <p className="text-muted-foreground">None.</p> : (
                            <ul>{r.periodMarks.map((m, i) => (
                              <li key={i} className="tabular-nums">
                                {m.date} · {SOURCE_LABEL[m.source]}{m.change != null ? ` · ${formatCurrency(m.change)}` : ''}
                                {m.note ? ` · ${m.note}` : m.supported ? '' : ' · no note or document'}
                              </li>
                            ))}</ul>
                          )}
                        </div>
                        {r.holdingType === 'company' && (
                          <div>
                            <p className="font-medium">
                              Latest reported figures
                              {r.latestFiguresSource && (
                                <> from <Link href={`/emails/${r.latestFiguresSource.emailId}`} className="underline">{r.latestFiguresSource.subject ?? 'an email'}</Link></>
                              )}
                            </p>
                            {r.figures.length === 0 ? <p className="text-muted-foreground">None reported.</p> : (
                              <ul className="grid gap-x-6 sm:grid-cols-2">{r.figures.map(f => (
                                <li key={f.metric} className="tabular-nums">
                                  {f.metric}: {typeof f.value === 'number' ? f.value.toLocaleString() : f.value}{f.unit ? ` ${f.unit}` : ''}
                                  <span className="text-muted-foreground"> ({f.period}{f.sourceEmailId ? <> · <Link href={`/emails/${f.sourceEmailId}`} className="underline">source</Link></> : f.manual ? ' · by hand' : ''})</span>
                                </li>
                              ))}</ul>
                            )}
                          </div>
                        )}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <p className="font-medium">Round documents</p>
                            {r.roundDocuments.length === 0 ? <p className="text-muted-foreground">None on file.</p>
                              : <ul>{r.roundDocuments.map(d => <li key={d.id}>{d.filename} <span className="text-muted-foreground">({d.uploadedAt})</span></li>)}</ul>}
                          </div>
                          <div>
                            <p className="font-medium">Documents added in the period</p>
                            {r.periodDocuments.length === 0 ? <p className="text-muted-foreground">None.</p>
                              : <ul>{r.periodDocuments.map(d => <li key={d.id}>{d.filename} <span className="text-muted-foreground">({d.uploadedAt})</span></li>)}</ul>}
                          </div>
                        </div>
                        <Link href={`/companies/${r.companyId}`} className="text-sm underline">Open the holding to add a document or a note</Link>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
