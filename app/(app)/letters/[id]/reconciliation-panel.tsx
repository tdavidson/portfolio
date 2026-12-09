'use client'

// The letter's reconciliation: whether the quarter's figures tie across the books, the outside
// ledger, the documents and the administrator, and the frozen figure set the letter is written from.
// Runs the checks, takes a person's reason for a break, and holds the vehicle's Required switch.
// Hidden for a member without LP capital access (the routes refuse them).

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Loader2, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import type { CheckResult, LetterCheckSettings, StoredReconciliation } from '@/lib/letter-reconciliation/types'

interface State {
  reconciliation: StoredReconciliation | null
  changesSinceRun: { label: string }[]
  figureSet: { id: string; hash: string; frozenAt: string; changesSince: { label: string }[] } | null
  settings: LetterCheckSettings
}

function quarterEnd(year: number, quarter: number): string {
  const month = quarter * 3
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

const money = (v: unknown) => typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }).replace(/^-(.*)$/, '($1)') : String(v ?? '—')

export function ReconciliationPanel({ group, year, quarter, onChange }: { group: string; year: number; quarter: number; onChange?: () => void }) {
  const qe = quarterEnd(year, quarter)
  const [state, setState] = useState<State | null>(null)
  const [hidden, setHidden] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showRun, setShowRun] = useState(false)
  const [source, setSource] = useState<'quickbooks' | 'carta'>('quickbooks')
  const [trialBalance, setTrialBalance] = useState('')
  const [journal, setJournal] = useState('')
  const [explaining, setExplaining] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [showTied, setShowTied] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounting/letter-reconciliation?group=${encodeURIComponent(group)}&quarter_end=${qe}`)
    if (res.status === 401 || res.status === 403) { setHidden(true); return }
    if (res.ok) setState(await res.json())
  }, [group, qe])

  useEffect(() => { load() }, [load])

  async function run() {
    setBusy(true); setError(null)
    const outside = trialBalance.trim() || journal.trim()
      ? [{ source, ...(trialBalance.trim() ? { trial_balance: { text: trialBalance } } : {}), ...(journal.trim() ? { journal: { text: journal } } : {}), read_with: 'Pasted on the letter page' }]
      : undefined
    const res = await fetch('/api/accounting/letter-reconciliation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group, quarter_end: qe, ...(outside ? { outside_ledgers: outside } : {}) }),
    })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'The reconciliation could not run.')
    else { setShowRun(false); await load(); onChange?.() }
    setBusy(false)
  }

  async function explain(key: string) {
    if (!note.trim()) return
    setBusy(true); setError(null)
    const res = await fetch('/api/accounting/letter-reconciliation/explain', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group, quarter_end: qe, check_key: key, note }),
    })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'The explanation could not be saved.')
    else { setExplaining(null); setNote(''); await load(); onChange?.() }
    setBusy(false)
  }

  async function setRequired(required: boolean) {
    setError(null)
    const res = await fetch('/api/accounting/letter-reconciliation/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ group, mode: required ? 'required' : 'advisory' }),
    })
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? 'The setting could not be saved.')
    else { await load(); onChange?.() }
  }

  if (hidden) return null
  const r = state?.reconciliation
  const shown = (r?.checks ?? []).filter(c => showTied || c.status === 'open' || c.status === 'explained')
  const stale = (state?.changesSinceRun.length ?? 0) > 0 || (state?.figureSet?.changesSince.length ?? 0) > 0

  return (
    <div className="rounded-card border p-4 space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-xs font-medium flex-1">Reconciliation · {qe}</p>
        <button onClick={() => setShowRun(v => !v)} className="text-muted-foreground hover:text-foreground" title="Run the checks" disabled={busy}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>

      {!state ? (
        <p className="text-xs text-muted-foreground">Loading...</p>
      ) : !r ? (
        <p className="text-xs text-muted-foreground">Not reconciled yet. Run the checks before drafting, so the letter is written from figures that tie.</p>
      ) : (
        <div className="space-y-1">
          <p className={`text-sm flex items-center gap-1.5 ${r.status === 'passed' && !stale ? 'text-success' : 'text-warning'}`}>
            {r.status === 'passed' && !stale ? <Check className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
            {r.status === 'passed'
              ? stale ? 'Reconciled, but the books changed since. Run it again.' : 'Reconciled.'
              : `${r.summary.open} open ${r.summary.open === 1 ? 'break' : 'breaks'}.`}
          </p>
          <p className="text-[10px] text-muted-foreground/70 tabular-nums">
            Run {new Date(r.runAt).toLocaleString()} · {r.summary.tied} tied · {r.summary.explained} explained · {r.summary.notApplicable} not applicable
          </p>
          {state.figureSet && (
            <p className="text-[10px] text-muted-foreground/70">
              Figure set {state.figureSet.hash.slice(0, 12)}, frozen {state.figureSet.frozenAt.slice(0, 10)}
              {state.figureSet.changesSince.length ? ` · stale (${state.figureSet.changesSince.length} later ${state.figureSet.changesSince.length === 1 ? 'change' : 'changes'})` : ''}
            </p>
          )}
        </div>
      )}

      {showRun && (
        <div className="space-y-2 rounded-md bg-muted/30 p-2">
          <p className="text-[11px] text-muted-foreground">
            For a vehicle with books in an outside ledger, paste its trial balance at the quarter end and its journal since the quarter start. Leave them empty otherwise.
          </p>
          <select value={source} onChange={e => setSource(e.target.value as 'quickbooks' | 'carta')} className="w-full rounded-md border bg-background px-2 py-1 text-xs">
            <option value="quickbooks">QuickBooks</option>
            <option value="carta">Carta GL</option>
          </select>
          <Textarea value={trialBalance} onChange={e => setTrialBalance(e.target.value)} placeholder="Trial balance export (optional)" className="text-xs min-h-[60px]" />
          <Textarea value={journal} onChange={e => setJournal(e.target.value)} placeholder="Journal export (optional)" className="text-xs min-h-[60px]" />
          <Button size="sm" onClick={run} disabled={busy}>{busy ? 'Running...' : 'Run the checks'}</Button>
        </div>
      )}

      {shown.length > 0 && (
        <div className="space-y-2">
          {shown.map(c => <CheckLine key={c.key} check={c} explaining={explaining === c.key} note={note} busy={busy}
            onExplain={() => { setExplaining(explaining === c.key ? null : c.key); setNote('') }} onNote={setNote} onSave={() => explain(c.key)} />)}
        </div>
      )}
      {r && (
        <button onClick={() => setShowTied(v => !v)} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
          {showTied ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}{showTied ? 'Hide' : 'Show'} every check
        </button>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      {state && (
        <label className="flex items-start gap-2 border-t pt-3">
          <Switch checked={state.settings.mode === 'required'} onCheckedChange={setRequired} />
          <span className="text-[11px] text-muted-foreground leading-snug">
            <span className="text-foreground font-medium">Required.</span>{' '}
            {state.settings.mode === 'required'
              ? 'A letter for this vehicle cannot be marked final while a break is open or its figures are stale.'
              : 'Off: problems are flagged on the draft and nothing is refused.'}
          </span>
        </label>
      )}
    </div>
  )
}

function CheckLine({ check: c, explaining, note, busy, onExplain, onNote, onSave }: {
  check: CheckResult; explaining: boolean; note: string; busy: boolean
  onExplain: () => void; onNote: (v: string) => void; onSave: () => void
}) {
  const tone = c.status === 'open' ? 'text-warning' : c.status === 'explained' ? 'text-muted-foreground' : c.status === 'tied' ? 'text-success' : 'text-muted-foreground'
  return (
    <div className="text-xs space-y-1">
      <p className="flex gap-1.5">
        <span className={`shrink-0 ${tone}`}>{c.status === 'open' ? <AlertTriangle className="h-3 w-3 mt-0.5" /> : <Check className="h-3 w-3 mt-0.5" />}</span>
        <span className="flex-1">
          <span className="font-medium">{c.subject ?? c.label}</span>
          {c.subject && <span className="text-muted-foreground"> · {c.label}</span>}
        </span>
      </p>
      {(c.a || c.b) && (
        <p className="pl-[18px] text-[11px] text-muted-foreground tabular-nums">
          {c.a && <>{money(c.a.value)} <span className="opacity-70">({c.a.source})</span></>}
          {c.a && c.b && ' vs '}
          {c.b && <>{money(c.b.value)} <span className="opacity-70">({c.b.source})</span></>}
          {c.difference != null && c.difference !== 0 && <> · difference {money(c.difference)}</>}
        </p>
      )}
      {c.cause && <p className="pl-[18px] text-[11px] text-muted-foreground">{c.cause}</p>}
      {c.explanation && <p className="pl-[18px] text-[11px] text-muted-foreground">Explained: {c.explanation.note}</p>}
      {c.status === 'open' && (
        <div className="pl-[18px]">
          <button onClick={onExplain} className="text-[11px] text-primary hover:underline">{explaining ? 'Cancel' : 'Explain'}</button>
          {explaining && (
            <div className="mt-1 space-y-1">
              <Textarea value={note} onChange={e => onNote(e.target.value)} placeholder="Why the difference is right" className="text-xs min-h-[50px]" />
              <Button size="sm" onClick={onSave} disabled={busy || !note.trim()}>Save</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
