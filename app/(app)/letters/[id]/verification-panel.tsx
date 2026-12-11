'use client'

// The letter's verification: its text checked against the quarter's frozen figure set (every number
// matched, every table added up, the figures re-read live) and the narrative checks. Runs on demand;
// drafting and writing run the number checks on their own.

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, Loader2, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { StoredVerification } from '@/lib/letter-verification/store'

export function VerificationPanel({ letterId, version }: { letterId: string; version?: string }) {
  const [v, setV] = useState<StoredVerification | null>(null)
  const [current, setCurrent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(0)

  const load = useCallback(async () => {
    const res = await fetch(`/api/lp-letters/${letterId}/verify`)
    if (res.ok) { const j = await res.json(); setV(j.verification); setCurrent(j.current) }
  }, [letterId])

  useEffect(() => { load() }, [load, version])

  async function run() {
    setBusy(true); setError(null)
    const res = await fetch(`/api/lp-letters/${letterId}/verify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) setError(j.error ?? 'The letter could not be verified.')
    else { setV(j.verification); setCurrent(j.current); setPending(j.verification?.narrativeReview?.length ?? 0) }
    setBusy(false)
  }

  const failures = v?.findings.filter(f => f.severity === 'failure') ?? []
  const warnings = v?.findings.filter(f => f.severity === 'warning') ?? []

  return (
    <div className="rounded-card border p-4 space-y-2">
      <div className="flex items-center gap-2">
        <p className="text-xs font-medium flex-1">Verification</p>
        <Button size="sm" variant="outline" onClick={run} disabled={busy} className="h-7 text-xs">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />} Verify
        </Button>
      </div>
      {!v ? (
        <p className="text-xs text-muted-foreground">Not verified yet. Verifying checks every number against the frozen figures, adds up the tables and reads the narrative.</p>
      ) : (
        <>
          <p className={`text-sm flex items-center gap-1.5 ${v.status === 'passed' && current ? 'text-success' : 'text-warning'}`}>
            {v.status === 'passed' && current ? <Check className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
            {!current ? 'The letter changed since it was verified.' : v.status === 'passed' ? 'Verified.' : `${failures.length} ${failures.length === 1 ? 'failure' : 'failures'}.`}
          </p>
          <p className="text-[10px] text-muted-foreground/70 tabular-nums">
            {new Date(v.runAt).toLocaleString()} · {v.summary.numbers.checked} numbers ({v.summary.numbers.fromFigureSet} from the figure set, {v.summary.numbers.fromSources} from sources) · {v.summary.tables} tables
          </p>
          {[...failures, ...warnings].slice(0, 20).map((f, i) => (
            <p key={i} className="text-xs flex gap-1.5">
              <AlertTriangle className={`h-3 w-3 mt-0.5 shrink-0 ${f.severity === 'failure' ? 'text-warning' : 'text-muted-foreground'}`} />
              <span>{f.section ? <span className="text-muted-foreground">{f.section}: </span> : null}{f.message}</span>
            </p>
          ))}
          {(pending > 0 || v.narrative.mode === 'pending') && (
            <p className="text-[11px] text-muted-foreground">
              {v.narrative.candidates ?? pending} sentences need a reader (claims and market figures). With no AI model chosen, ask your assistant to run lp_letter_verify on this letter.
            </p>
          )}
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
