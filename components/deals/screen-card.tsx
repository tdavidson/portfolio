'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, ListChecks, RefreshCw, AlertTriangle } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Markdown } from '@/components/markdown'

/**
 * The deal's screen with the fund's own screening skill (Settings → Deal screening). Every new deal
 * is screened on arrival; Run screen queues it again (after the skill changed, say). While a screen
 * is waiting or running the card checks back every few seconds.
 */

interface Screen {
  verdict: 'advance' | 'maybe' | 'pass'
  fitScore: string | null
  summary: string | null
  reportMd: string | null
  fields: Record<string, unknown>
  door: string
  runner: string | null
  skillVersion: number | null
  createdAt: string
}

interface ScreenState {
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped' | null
  error: string | null
  runs: number
  hasSkill: boolean
  screen: Screen | null
}

const VERDICT: Record<Screen['verdict'], { label: string; variant: 'default' | 'secondary' | 'outline' }> = {
  advance: { label: 'Advance', variant: 'default' },
  maybe: { label: 'Maybe', variant: 'secondary' },
  pass: { label: 'Pass', variant: 'outline' },
}

const DOOR: Record<string, string> = {
  automatic: 'on arrival', app: 'from the app', mcp: 'over MCP', assistant: 'by an assistant',
}

export function DealScreenCard({ dealId }: { dealId: string }) {
  const [state, setState] = useState<ScreenState | null>(null)
  const [queueing, setQueueing] = useState(false)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [showReport, setShowReport] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/deals/${dealId}/screen`).catch(() => null)
    if (res?.ok) setState(await res.json())
  }, [dealId])

  useEffect(() => { load() }, [load])

  const waiting = state?.status === 'pending' || state?.status === 'running'
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [waiting, load])

  async function runScreen() {
    setQueueing(true)
    setQueueError(null)
    try {
      const res = await fetch(`/api/deals/${dealId}/screen`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setQueueError(body.error ?? 'Could not start the screen.')
        return
      }
      await load()
    } finally {
      setQueueing(false)
    }
  }

  if (!state) return null
  const hasSkill = state.hasSkill
  // Nothing to show on a fund that has never screened anything.
  if (!hasSkill && !state.screen) return null

  const s = state.screen
  const fields = s ? Object.entries(s.fields ?? {}) : []

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3 flex flex-row items-center justify-between">
        <CardTitle className="text-base flex items-center gap-2">
          <ListChecks className="h-4 w-4" />
          Screen
          {s && <Badge variant={VERDICT[s.verdict].variant}>{VERDICT[s.verdict].label}</Badge>}
        </CardTitle>
        {hasSkill && (
          <Button variant="outline" size="sm" onClick={runScreen} disabled={queueing || waiting}>
            {queueing || waiting ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <RefreshCw className="h-3.5 w-3.5 mr-1" />}
            {waiting ? 'Screening…' : s ? 'Run again' : 'Run screen'}
          </Button>
        )}
      </CardHeader>
      <CardContent className="text-sm space-y-3">
        {state.status === 'failed' && state.error && (
          <p className="flex items-start gap-1.5 text-destructive"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />The last screen failed: {state.error}</p>
        )}
        {state.status === 'skipped' && state.error && <p className="text-muted-foreground">{state.error}</p>}
        {queueError && <p className="text-destructive">{queueError}</p>}

        {s ? (
          <>
            {s.summary && <p className="whitespace-pre-wrap">{s.summary}</p>}
            {fields.length > 0 && (
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1">
                {fields.map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-2 border-b py-1">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="tabular-nums text-right">{v == null ? '—' : String(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
            {s.reportMd && (
              <div>
                <Button variant="ghost" size="sm" className="px-0" onClick={() => setShowReport(v => !v)}>
                  {showReport ? 'Hide full report' : 'Show full report'}
                </Button>
                {showReport && <div className="mt-2"><Markdown>{s.reportMd}</Markdown></div>}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Screened {DOOR[s.door] ?? ''} on {new Date(s.createdAt).toLocaleString()}
              {s.skillVersion != null && <> with skill version <span className="tabular-nums">{s.skillVersion}</span></>}
              {state.runs > 1 && <> · <span className="tabular-nums">{state.runs}</span> screens in all</>}
            </p>
          </>
        ) : !waiting && state.status !== 'failed' && (
          <p className="text-muted-foreground">Not screened yet.</p>
        )}
        {waiting && !s && <p className="text-muted-foreground">Screening with the fund&apos;s skill…</p>}
        {s && <AffinityWrites dealId={dealId} refreshKey={s.createdAt} />}
      </CardContent>
    </Card>
  )
}

interface Write {
  id: string
  status: 'proposed' | 'posting' | 'posted' | 'failed' | 'skipped' | 'rejected'
  plan: { company: { name: string }; note: { html: string } | null; fields: Array<{ key: string; value: string | number }>; createEntry: boolean; status: { value: string } | null }
  result: { notWritten?: string[]; createdEntry?: boolean } | null
  error: string | null
  postedAt: string | null
  createdAt: string
}

const WRITE_STATUS: Record<Write['status'], string> = {
  proposed: 'Waiting for approval', posting: 'Posting…', posted: 'Written to Affinity', failed: 'Failed',
  skipped: 'Skipped', rejected: 'Not written',
}

/** What the screen writes to the fund's Affinity, with Approve and Reject while it waits. */
function AffinityWrites({ dealId, refreshKey }: { dealId: string; refreshKey: string }) {
  const [writes, setWrites] = useState<Write[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showNote, setShowNote] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/deals/${dealId}/affinity`).catch(() => null)
    if (res?.ok) setWrites((await res.json()).writes ?? [])
  }, [dealId])
  useEffect(() => { load() }, [load, refreshKey])

  const w = writes?.[0]
  if (!w) return null

  async function decide(action: 'approve' | 'reject') {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/deals/${dealId}/affinity`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ writeId: w!.id, action }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) setError(body.error ?? 'Could not do that.')
      await load()
    } finally {
      setBusy(false)
    }
  }

  const canApprove = w.status === 'proposed' || w.status === 'failed' || w.status === 'skipped'
  return (
    <div className="rounded-card border p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">Affinity <span className="ml-1 font-normal text-muted-foreground">{WRITE_STATUS[w.status]}</span></div>
        {canApprove && (
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => decide('approve')}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
              {w.status === 'proposed' ? 'Approve and post' : 'Try again'}
            </Button>
            {w.status !== 'skipped' && <Button size="sm" variant="outline" disabled={busy} onClick={() => decide('reject')}>Reject</Button>}
          </div>
        )}
      </div>
      <ul className="text-xs text-muted-foreground space-y-0.5">
        {w.plan.note && <li>A screening note on {w.plan.company.name} <Button variant="ghost" size="sm" className="h-auto px-1 py-0 text-xs" onClick={() => setShowNote(v => !v)}>{showNote ? 'hide' : 'show'}</Button></li>}
        {w.plan.fields.map((f, i) => <li key={i}>{f.key}: {String(f.value)}</li>)}
        {w.plan.createEntry && <li>Adds the company to the list if it is not there{w.plan.status ? `, as ${w.plan.status.value}` : ''}</li>}
      </ul>
      {showNote && w.plan.note && <div className="text-xs border-l-2 pl-2 whitespace-pre-wrap">{w.plan.note.html.replace(/<li>/g, '- ').replace(/<\/(p|li|ul)>/g, '\n').replace(/<[^>]+>/g, '')}</div>}
      {w.error && <p className={w.status === 'failed' ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'}>{w.error}</p>}
      {w.result?.notWritten?.length ? <p className="text-xs text-muted-foreground">Not written: {w.result.notWritten.join('; ')}</p> : null}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
