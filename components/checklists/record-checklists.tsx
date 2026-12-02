'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ChevronRight, ListTodo, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ChecklistStatusBadge, progressLabel } from '@/components/checklists/badges'
import { ChecklistBody } from '@/components/checklists/checklist-body'
import type { Checklist, ChecklistTemplate, RecordType } from '@/lib/checklists/types'

const CHANGED_EVENT = 'checklist:changed'

/**
 * The checklists on one record, shown on that record's own page: a call or distribution on the
 * capital accounts page, a close on the periods page, a quarter's statements on the statement
 * review page, a letter in the letter editor. Each opens in place to be worked and reviewed, and a
 * member who can work this record type starts one from the fund's templates here.
 *
 * Renders nothing when there is nothing to show: no checklist on the record and no template the
 * person could start, or a request that fails (the demo, an area they cannot see).
 */
export function RecordChecklists({ recordType, subjectId, vehicle, periodEnd, className, wrap }: {
  recordType: RecordType
  /** The call's, distribution's or letter's id. */
  subjectId?: string | null
  /** For a close or a quarter's statements: the vehicle (id or name) and the period end. */
  vehicle?: string | null
  periodEnd?: string | null
  className?: string
  /** Wraps the panel when it has something to show (a table row on the periods page). */
  wrap?: (panel: React.ReactNode) => React.ReactNode
}) {
  const [checklists, setChecklists] = useState<Checklist[] | null>(null)
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([])
  const [canWork, setCanWork] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Bumped when the same checklist changes in another panel on the page (a close shows in its
  // period's row and in the close preview), so this one reloads rather than going stale.
  const [version, setVersion] = useState(0)
  const [marker] = useState(() => ({}))
  const idsRef = useRef<string[]>([])
  useEffect(() => { idsRef.current = (checklists ?? []).map(c => c.id) }, [checklists])

  const isPeriod = recordType === 'period_close' || recordType === 'lp_statements'
  const ready = isPeriod ? !!vehicle && !!periodEnd : !!subjectId
  const query = new URLSearchParams({ record_type: recordType })
  if (isPeriod) { if (vehicle) query.set('vehicle', vehicle); if (periodEnd) query.set('period_end', periodEnd) }
  else if (subjectId) query.set('subject_id', subjectId)
  const qs = query.toString()

  const load = useCallback(async () => {
    if (!ready) return
    try {
      const [list, tpl] = await Promise.all([
        fetch(`/api/checklists?${qs}`).then(r => (r.ok ? r.json() : null)),
        fetch(`/api/checklists/templates?record_type=${recordType}`).then(r => (r.ok ? r.json() : null)),
      ])
      if (!list) { setChecklists([]); return }
      setChecklists(list.checklists ?? [])
      setCanWork(Array.isArray(list.writable) && list.writable.includes(recordType))
      setTemplates(tpl?.templates ?? [])
    } catch {
      setChecklists([])
    }
  }, [ready, qs, recordType])

  useEffect(() => {
    void load()
    // A link to one checklist (`?checklist=<id>`, what the checklist tools hand out) opens it.
    try {
      const want = new URLSearchParams(window.location.search).get('checklist')
      if (want) setOpenId(want)
    } catch { /* no window in a prerender */ }
  }, [load])

  useEffect(() => {
    const onChanged = (e: Event) => {
      const { id, source } = (e as CustomEvent<{ id: string; source: object }>).detail ?? {}
      if (source === marker && id) return
      if (!idsRef.current.includes(id)) return
      setVersion(v => v + 1)
      void load()
    }
    window.addEventListener(CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(CHANGED_EVENT, onChanged)
  }, [load, marker])

  function changed(next: Checklist) {
    setChecklists(list => (list ?? []).map(x => (x.id === next.id ? { ...x, ...next } : x)))
    window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { id: next.id, source: marker } }))
  }

  async function start(templateId: string) {
    setStarting(true)
    setError(null)
    const r = await fetch('/api/checklists', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isPeriod ? { template_id: templateId, vehicle, period_end: periodEnd } : { template_id: templateId, subject_id: subjectId }),
    })
    const body = await r.json().catch(() => ({}))
    setStarting(false)
    if (!r.ok) { setError(body.error ?? 'Could not start the checklist.'); return }
    await load()
    if (body.checklist?.id) setOpenId(body.checklist.id)
  }

  if (!ready || checklists === null) return null
  const startable = canWork ? templates.filter(t => !t.archived && !checklists.some(c => c.templateId === t.id)) : []
  // A fund that keeps no template for this kind of record sees nothing here: templates are set up
  // in Settings, so a record page stays as it was until the fund opts in.
  if (checklists.length === 0 && startable.length === 0) return null

  const panel = (
    <div className={className ?? 'mt-3 space-y-2'}>
      {checklists.map(c => (
        <ChecklistRow key={`${c.id}:${version}`} summary={c} open={openId === c.id} canWork={canWork}
          onToggle={() => setOpenId(id => (id === c.id ? null : c.id))}
          onChange={changed} />
      ))}
      {startable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {startable.map(t => (
            <Button key={t.id} size="sm" variant="outline" disabled={starting} onClick={() => start(t.id)}>
              {starting ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Plus className="mr-1 h-3.5 w-3.5" />}
              {checklists.length === 0 && startable.length === 1 ? 'Start checklist' : `Start ${t.name}`}
            </Button>
          ))}
        </div>
      )}
      {canWork && (
        <Link href={`/settings/checklists?type=${recordType}`} className="inline-flex items-center gap-1 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
          <ListTodo className="h-3.5 w-3.5" />Checklist templates
        </Link>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
  return wrap ? <>{wrap(panel)}</> : panel
}

function ChecklistRow({ summary, open, canWork, onToggle, onChange }: {
  summary: Checklist
  open: boolean
  canWork: boolean
  onToggle: () => void
  onChange: (c: Checklist) => void
}) {
  const [full, setFull] = useState<Checklist | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || full) return
    fetch(`/api/checklists/${summary.id}`)
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error ?? 'Could not load the checklist.')
        setFull(body.checklist)
      })
      .catch(e => setError((e as Error).message))
  }, [open, full, summary.id])

  const c = full ?? summary
  return (
    <div className="rounded-card border bg-muted/20">
      <button type="button" onClick={onToggle} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left">
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
          <ListTodo className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">{c.templateName}</span>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{progressLabel(c.counts)}</span>
          {c.counts.flagged > 0 && <span className="shrink-0 text-sm text-warning">{c.counts.flagged} flagged</span>}
        </span>
        <ChecklistStatusBadge status={c.status} />
      </button>
      {open && (
        <div className="border-t px-3 py-3">
          {error ? <p className="text-sm text-destructive">{error}</p>
            : !full ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>
            : <ChecklistBody checklist={full} canWork={canWork} onChange={next => { setFull(next); onChange(next) }} />}
        </div>
      )}
    </div>
  )
}
