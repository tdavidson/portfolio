'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ListTodo, Loader2, Plus, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { EmptyState } from '@/components/ui/empty-state'
import { ChecklistStatusBadge, progressLabel } from '@/components/checklists/badges'
import { RECORD_TYPE_META, type Checklist, type ChecklistTemplate, type RecordType } from '@/lib/checklists/types'

type Filter = 'outstanding' | 'approved' | 'all'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'outstanding', label: 'Outstanding' },
  { key: 'approved', label: 'Approved' },
  { key: 'all', label: 'All' },
]

const SELECT_CLASS = 'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

/**
 * Checklists on the fund's records (lib/checklists). A client page, so it declares nothing in
 * page-domains.ts: the list comes from /api/checklists, which trims every row to the record types
 * (and entities) the person can see, and each change goes through routes that re-check write access
 * on the checklist's own record type.
 */
export default function ChecklistsPage() {
  const router = useRouter()
  const [filter, setFilter] = useState<Filter>('outstanding')
  const [checklists, setChecklists] = useState<Checklist[] | null>(null)
  const [writable, setWritable] = useState<RecordType[]>([])
  const [error, setError] = useState<string | null>(null)
  const [templates, setTemplates] = useState<ChecklistTemplate[]>([])
  const [starting, setStarting] = useState(false)

  const load = useCallback(() => {
    setChecklists(null)
    const q = filter === 'all' ? '' : `?status=${filter}`
    fetch(`/api/checklists${q}`)
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error ?? 'Could not load checklists.')
        setChecklists(body.checklists)
        setWritable(body.writable ?? [])
      })
      .catch(e => setError((e as Error).message))
  }, [filter])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    fetch('/api/checklists/templates').then(r => (r.ok ? r.json() : null)).then(b => b && setTemplates(b.templates ?? [])).catch(() => {})
  }, [])

  const startable = templates.filter(t => writable.includes(t.recordType))

  return (
    <div className="p-4 md:p-8">
      <div className="flex max-w-5xl flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Checklists</h1>
          <p className="text-sm text-muted-foreground">
            The fund&apos;s controls for each close, capital call, distribution, set of LP statements and LP letter. People and assistants work the items; a reviewer approves.
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href="/checklists/templates"><Settings2 className="mr-1.5 h-4 w-4" />Templates</Link>
          </Button>
          {startable.length > 0 && (
            <Button size="sm" onClick={() => setStarting(s => !s)}><Plus className="mr-1.5 h-4 w-4" />Start a checklist</Button>
          )}
        </div>
      </div>

      {starting && (
        <StartForm
          templates={startable}
          onCancel={() => setStarting(false)}
          onStarted={id => router.push(`/checklists/${id}`)}
        />
      )}

      <div className="mt-6 flex max-w-5xl gap-1 border-b">
        {FILTERS.map(f => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${filter === f.key ? 'border-foreground font-medium' : 'border-transparent text-muted-foreground hover:text-foreground'}`}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div className="mt-4 max-w-5xl">
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : checklists === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p>
        ) : checklists.length === 0 ? (
          <EmptyState
            icon={ListTodo}
            action={templates.length === 0 && writable.length > 0
              ? <Button asChild size="sm"><Link href="/checklists/templates">Set up a template</Link></Button>
              : undefined}
          >
            {templates.length === 0
              ? 'No checklist templates yet. Start from a generic one and make it the fund’s own.'
              : filter === 'outstanding' ? 'Nothing outstanding.' : 'No checklists here yet.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-card border bg-card">
            <table className="w-full text-sm">
              <thead className="border-b text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Checklist</th>
                  <th className="px-4 py-2 font-medium">Type</th>
                  <th className="px-4 py-2 font-medium">Progress</th>
                  <th className="px-4 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {checklists.map(c => (
                  <tr key={c.id} className="border-b last:border-0 hover:bg-accent/50">
                    <td className="px-4 py-2">
                      <Link href={c.link} className="font-medium hover:underline">{c.title}</Link>
                      <div className="text-xs text-muted-foreground">{c.templateName}, version {c.templateVersion}</div>
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">{c.recordLabel}</td>
                    <td className="px-4 py-2 tabular-nums">
                      {progressLabel(c.counts)}
                      {c.counts.flagged > 0 && <span className="ml-2 text-warning">{c.counts.flagged} flagged</span>}
                    </td>
                    <td className="px-4 py-2"><ChecklistStatusBadge status={c.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function StartForm({ templates, onCancel, onStarted }: {
  templates: ChecklistTemplate[]
  onCancel: () => void
  onStarted: (id: string) => void
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '')
  const template = templates.find(t => t.id === templateId) ?? null
  const meta = template ? RECORD_TYPE_META[template.recordType] : null
  const [candidates, setCandidates] = useState<{ id: string; label: string }[] | null>(null)
  const [subject, setSubject] = useState('')
  const [periodEnd, setPeriodEnd] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const recordType = template?.recordType
  useEffect(() => {
    if (!recordType) return
    setCandidates(null)
    setSubject('')
    fetch(`/api/checklists?candidates=${recordType}`)
      .then(r => r.json())
      .then(b => {
        const list = b.candidates ?? []
        setCandidates(list)
        if (list.length > 0) setSubject(list[0].id)
      })
      .catch(() => setCandidates([]))
  }, [recordType])

  const isPeriod = meta?.subject === 'period'
  const canStart = useMemo(() => !!template && !!subject && (!isPeriod || /^\d{4}-\d{2}-\d{2}$/.test(periodEnd)), [template, subject, isPeriod, periodEnd])

  async function start() {
    if (!template) return
    setBusy(true)
    setError(null)
    const body = isPeriod ? { template_id: template.id, vehicle: subject, period_end: periodEnd } : { template_id: template.id, subject_id: subject }
    const r = await fetch('/api/checklists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const out = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setError(out.error ?? 'Could not start the checklist.'); return }
    onStarted(out.checklist.id)
  }

  return (
    <div className="mt-4 max-w-5xl space-y-4 rounded-card border bg-card p-4">
      <div className="grid gap-4 md:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="cl-template">Template</Label>
          <select id="cl-template" className={SELECT_CLASS} value={templateId} onChange={e => setTemplateId(e.target.value)}>
            {templates.map(t => <option key={t.id} value={t.id}>{RECORD_TYPE_META[t.recordType].label}: {t.name}</option>)}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cl-subject">{isPeriod ? 'Vehicle' : meta?.label ?? 'Record'}</Label>
          {candidates === null ? (
            <p className="flex h-9 items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading…</p>
          ) : candidates.length === 0 ? (
            <p className="flex h-9 items-center text-sm text-muted-foreground">Nothing to start one on yet.</p>
          ) : (
            <select id="cl-subject" className={SELECT_CLASS} value={subject} onChange={e => setSubject(e.target.value)}>
              {candidates.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}
        </div>
        {isPeriod && (
          <div className="space-y-1.5">
            <Label htmlFor="cl-period">Period end</Label>
            <Input id="cl-period" type="date" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} />
          </div>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={!canStart || busy} onClick={start}>{busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Start</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}
