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
      </CardContent>
    </Card>
  )
}
