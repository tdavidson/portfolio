'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowDown, ArrowLeft, ArrowUp, Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { EmptyState } from '@/components/ui/empty-state'
import type { CheckDef } from '@/lib/checklists/check-catalogue'
import type { ChecklistTemplate, RecordType, TemplateItem } from '@/lib/checklists/types'

interface Payload {
  templates: ChecklistTemplate[]
  recordTypes: { key: RecordType; label: string; subject: 'record' | 'period' }[]
  writable: RecordType[]
  checks: CheckDef[]
}

type Draft = {
  id?: string
  recordType: RecordType
  name: string
  description: string
  autoAttach: boolean
  items: TemplateItem[]
  fromStarter?: boolean
  archived?: boolean
}

const SELECT_CLASS = 'flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const AUTO_ATTACH: RecordType[] = ['capital_call', 'distribution']
const blankItem = (): TemplateItem => ({ key: '', label: '', control: '', evidence: '', how_to: '', auto_check: null, required: false })

/**
 * The fund's checklist templates (lib/checklists/templates.ts). A client page, so it declares
 * nothing in page-domains.ts: /api/checklists/templates lists the record types the person can see
 * and saves only on those they can write.
 */
export default function ChecklistTemplatesPage() {
  const [data, setData] = useState<Payload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  // `?type=capital_call`, from a record page's "Set up a checklist" link, picks the type to start.
  const [initialType] = useState<string | null>(() => {
    try { return new URLSearchParams(window.location.search).get('type') } catch { return null }
  })

  const load = useCallback(() => {
    fetch(`/api/checklists/templates${showArchived ? '?archived=1' : ''}`)
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error ?? 'Could not load templates.')
        setData(body)
      })
      .catch(e => setError((e as Error).message))
  }, [showArchived])
  useEffect(() => { load() }, [load])

  if (error && !data) return <div className="p-4 md:p-8"><p className="text-sm text-destructive">{error}</p></div>
  if (!data) return <div className="p-4 md:p-8"><p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p></div>

  const labelOf = (t: RecordType) => data.recordTypes.find(r => r.key === t)?.label ?? t

  return (
    <div className="p-4 md:p-8">
      <div className="max-w-4xl space-y-4">
        <Link href="/settings" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" />Settings
        </Link>
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Checklist templates</h1>
          <p className="text-sm text-muted-foreground">
            Write each control once: what has to be true, what proves it, and how to complete it, so a person and an assistant work it the same way. Saving makes a new version; checklists already started keep theirs.
          </p>
          <p className="text-sm text-muted-foreground">
            Checklists are worked on the record they are for: a call or distribution on its vehicle&apos;s capital accounts, a close on the periods page, a quarter&apos;s statements on the statement review, a letter in its editor.
          </p>
        </div>

        {draft ? (
          <Editor
            draft={draft}
            checks={data.checks.filter(c => c.recordTypes.includes(draft.recordType))}
            recordLabel={labelOf(draft.recordType)}
            onCancel={() => setDraft(null)}
            onSaved={() => { setDraft(null); load() }}
          />
        ) : (
          <>
            {data.writable.length > 0 && <NewTemplate recordTypes={data.recordTypes.filter(r => data.writable.includes(r.key))} initialType={initialType} onPick={setDraft} />}
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <Switch checked={showArchived} onCheckedChange={setShowArchived} />Show archived
            </label>
            {data.templates.length === 0 ? (
              <EmptyState>No templates yet.</EmptyState>
            ) : (
              <ul className="divide-y rounded-card border bg-card">
                {data.templates.map(t => (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div>
                      <p className="font-medium">{t.name}{t.archived && <span className="ml-2 text-xs font-normal text-muted-foreground">Archived</span>}</p>
                      <p className="text-sm text-muted-foreground">
                        {labelOf(t.recordType)} · {t.items.length} item{t.items.length === 1 ? '' : 's'} · version {t.version}{t.autoAttach ? ' · starts on every new one' : ''}
                      </p>
                    </div>
                    {data.writable.includes(t.recordType) && (
                      <Button size="sm" variant="outline" onClick={() => setDraft({
                        id: t.id, recordType: t.recordType, name: t.name, description: t.description, autoAttach: t.autoAttach, items: t.items, archived: t.archived,
                      })}>Edit</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function NewTemplate({ recordTypes, initialType, onPick }: { recordTypes: Payload['recordTypes']; initialType: string | null; onPick: (d: Draft) => void }) {
  const [type, setType] = useState<RecordType>(recordTypes.find(r => r.key === initialType)?.key ?? recordTypes[0].key)
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-card border bg-card p-4">
      <div className="min-w-48 flex-1 space-y-1.5">
        <Label htmlFor="new-type">New template for</Label>
        <select id="new-type" className={SELECT_CLASS} value={type} onChange={e => setType(e.target.value as RecordType)}>
          {recordTypes.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
        </select>
      </div>
      <Button size="sm" onClick={() => onPick({ recordType: type, name: '', description: '', autoAttach: false, items: [], fromStarter: true })}>
        Start from the generic one
      </Button>
      <Button size="sm" variant="outline" onClick={() => onPick({ recordType: type, name: '', description: '', autoAttach: false, items: [blankItem()] })}>
        <Plus className="mr-1.5 h-4 w-4" />Blank
      </Button>
    </div>
  )
}

function Editor({ draft, checks, recordLabel, onCancel, onSaved }: {
  draft: Draft
  checks: CheckDef[]
  recordLabel: string
  onCancel: () => void
  onSaved: () => void
}) {
  const [d, setD] = useState<Draft>(draft)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // A new template from the generic starter: fetch it by saving once on the server would version it,
  // so fill the form from the starters the templates route lists.
  useEffect(() => {
    if (!draft.fromStarter) return
    fetch('/api/checklists/templates').then(r => r.json()).then(b => {
      const s = (b.starters ?? []).find((x: any) => x.recordType === draft.recordType)
      if (s) setD(prev => ({
        ...prev, name: prev.name || s.name, description: prev.description || s.description,
        items: s.items.map((i: any) => ({ ...blankItem(), ...i, auto_check: i.auto_check ?? null, required: i.required === true })),
      }))
    }).catch(() => {})
  }, [draft.fromStarter, draft.recordType])

  const setItem = (i: number, patch: Partial<TemplateItem>) => setD(prev => ({ ...prev, items: prev.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }))
  const move = (i: number, by: number) => setD(prev => {
    const items = [...prev.items]
    const j = i + by
    if (j < 0 || j >= items.length) return prev
    ;[items[i], items[j]] = [items[j], items[i]]
    return { ...prev, items }
  })

  async function save(extra: Record<string, unknown> = {}) {
    setBusy(true)
    setError(null)
    const r = await fetch('/api/checklists/templates', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(d.id ? { id: d.id } : { record_type: d.recordType }),
        name: d.name, description: d.description, auto_attach: d.autoAttach,
        items: d.items.map(i => ({ ...i, key: i.key || undefined, auto_check: i.auto_check || undefined })),
        ...extra,
      }),
    })
    const body = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setError(body.error ?? 'Could not save the template.'); return }
    onSaved()
  }

  return (
    <div className="space-y-4 rounded-card border bg-card p-4">
      <p className="text-sm text-muted-foreground">{recordLabel} template</p>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="tpl-name">Name</Label>
          <Input id="tpl-name" value={d.name} onChange={e => setD({ ...d, name: e.target.value })} />
        </div>
        {AUTO_ATTACH.includes(d.recordType) && (
          <label className="flex items-center gap-2 self-end pb-2 text-sm">
            <Switch checked={d.autoAttach} onCheckedChange={v => setD({ ...d, autoAttach: v })} />
            Start on every new {recordLabel.toLowerCase()}
          </label>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="tpl-desc">Description</Label>
        <Textarea id="tpl-desc" rows={2} value={d.description} onChange={e => setD({ ...d, description: e.target.value })} />
      </div>

      <ol className="space-y-3">
        {d.items.map((item, i) => (
          <li key={i} className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <span className="tabular-nums text-sm text-muted-foreground">{i + 1}.</span>
              <Input aria-label="Label" placeholder="Label" value={item.label} onChange={e => setItem(i, { label: e.target.value })} />
              <Button size="icon" variant="ghost" aria-label="Move up" onClick={() => move(i, -1)} disabled={i === 0}><ArrowUp className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" aria-label="Move down" onClick={() => move(i, 1)} disabled={i === d.items.length - 1}><ArrowDown className="h-4 w-4" /></Button>
              <Button size="icon" variant="ghost" aria-label="Remove" onClick={() => setD({ ...d, items: d.items.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
            </div>
            <Textarea rows={2} placeholder="Control: what has to be true" value={item.control} onChange={e => setItem(i, { control: e.target.value })} />
            <Textarea rows={2} placeholder="Evidence: what proves it" value={item.evidence} onChange={e => setItem(i, { evidence: e.target.value })} />
            <Textarea rows={2} placeholder="How to complete it" value={item.how_to} onChange={e => setItem(i, { how_to: e.target.value })} />
            <div className="flex flex-wrap items-center gap-4">
              <select aria-label="Automatic check" className={`${SELECT_CLASS} max-w-sm`} value={item.auto_check ?? ''} onChange={e => setItem(i, { auto_check: e.target.value || null })}>
                <option value="">No automatic check</option>
                {checks.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={item.required} onCheckedChange={v => setItem(i, { required: v })} />Required before approval
              </label>
            </div>
          </li>
        ))}
      </ol>
      <Button size="sm" variant="outline" onClick={() => setD({ ...d, items: [...d.items, blankItem()] })}><Plus className="mr-1.5 h-4 w-4" />Add item</Button>

      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button size="sm" disabled={busy || !d.name.trim() || d.items.length === 0} onClick={() => save()}>
          {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        {d.id && (d.archived
          ? <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => save({ archived: false })}>Restore</Button>
          : <Button size="sm" variant="ghost" className="ml-auto text-destructive" disabled={busy} onClick={() => save({ archived: true })}>Archive</Button>)}
      </div>
    </div>
  )
}
