'use client'

import { useEffect, useState } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/settings/section'

/**
 * Affinity write-back: what a screened deal writes to the fund's Affinity. Every write waits for a
 * team member to approve it on the deal page unless auto-post is on. Admin-only:
 * /api/settings/affinity-write-back refuses non-admins.
 */

interface Settings {
  enabled: boolean
  autoPost: boolean
  createEntries: boolean
  listId: number | null
  writeNote: boolean
  fieldMap: Record<string, number>
  statusFieldId: number | null
  statusBySource: Record<string, string>
  ownerFieldId: number | null
  writerUserId: string | null
}
interface Field { id: number; name: string; valueType: number; allowsMultiple: boolean; options: string[] }
interface Member { userId: string; email: string }

const BUILT_IN_SOURCES: Array<{ key: string; label: string }> = [
  { key: 'default', label: 'Any other source' },
  { key: 'email', label: 'Forwarded or sent by email' },
  { key: 'form', label: 'Submission form' },
  { key: 'manual', label: 'Added in the app or over MCP' },
]

const input = 'rounded-md border bg-background px-2 py-1 text-sm'

function FieldPick({ fields, value, onChange, id }: { fields: Field[]; value: number | null; onChange: (v: number | null) => void; id: string }) {
  return fields.length ? (
    <select id={id} className={input} value={value ?? ''} onChange={e => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">None</option>
      {fields.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
    </select>
  ) : (
    <input id={id} className={`${input} w-32`} placeholder="Field id" value={value ?? ''} onChange={e => onChange(Number(e.target.value.replace(/^field-/, '')) || null)} />
  )
}

function Check({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span><span className="font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></span>
    </label>
  )
}

export function AffinityWriteBackSettings() {
  const [s, setS] = useState<Settings | null>(null)
  const [sources, setSources] = useState<Array<{ id: string; name: string }>>([])
  const [members, setMembers] = useState<Member[]>([])
  const [waiting, setWaiting] = useState(0)
  const [fields, setFields] = useState<Field[]>([])
  const [mapRows, setMapRows] = useState<Array<{ key: string; fieldId: string }>>([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    (async () => {
      const [r, m] = await Promise.all([
        fetch('/api/settings/affinity-write-back').then(x => (x.ok ? x.json() : null)).catch(() => null),
        fetch('/api/settings/members').then(x => (x.ok ? x.json() : null)).catch(() => null),
      ])
      if (r?.settings) {
        setS(r.settings)
        setSources(r.sources ?? [])
        setWaiting(r.waiting ?? 0)
        setMapRows(Object.entries(r.settings.fieldMap as Record<string, number>).map(([key, id]) => ({ key, fieldId: String(id) })))
      }
      if (m?.members) setMembers((m.members as Member[]).map(x => ({ userId: x.userId, email: x.email })))
    })()
  }, [])

  if (!s) return null
  const set = (patch: Partial<Settings>) => setS({ ...s, ...patch })
  const fieldName = (id: number | null) => fields.find(f => f.id === id)?.name
  const statusOptions = fields.find(f => f.id === s.statusFieldId)?.options ?? []

  async function loadFields() {
    if (!s?.listId) return
    setBusy(true)
    setMsg(null)
    const res = await fetch(`/api/settings/affinity-write-back?fields=${s.listId}`)
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setMsg({ ok: false, text: data.error ?? 'Could not read the list.' }); return }
    setFields(data.fields ?? [])
  }

  async function save() {
    if (!s) return
    setBusy(true)
    setMsg(null)
    const fieldMap = Object.fromEntries(mapRows.filter(r => r.key.trim() && Number(r.fieldId) > 0).map(r => [r.key.trim(), Number(r.fieldId)]))
    const res = await fetch('/api/settings/affinity-write-back', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: s.enabled, auto_post: s.autoPost, create_entries: s.createEntries, list_id: s.listId, write_note: s.writeNote,
        field_map: fieldMap, status_field_id: s.statusFieldId, status_by_source: s.statusBySource,
        owner_field_id: s.ownerFieldId, writer_user_id: s.writerUserId,
      }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) { setMsg({ ok: false, text: data.error ?? 'Could not save.' }); return }
    setS(data.settings)
    setMsg({ ok: true, text: 'Saved.' })
  }

  return (
    <Section title="Affinity write-back">
      <div className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          After a deal is screened, write the result to your Affinity deal list, as the team member the deal belongs to
          (with their own Affinity key, or the writer below when they have not connected one). On a company already on
          the list only a note and the mapped fields are added; its status, stage and owners are never changed.
          {waiting > 0 && <> {waiting} write{waiting === 1 ? ' is' : 's are'} waiting for approval on their deals.</>}
        </p>

        <div className="space-y-2">
          <Check label="Write screened deals to Affinity" hint="Each write waits for approval on the deal page unless auto-post is on." checked={s.enabled} onChange={v => set({ enabled: v })} />
          <Check label="Post without approval" hint="Off at first; turn it on once the writes look right." checked={s.autoPost} onChange={v => set({ autoPost: v })} />
          <Check label="Add new companies to the list" hint="When a deal is not in Affinity yet, create the company and its list entry, with the status and owner below. Off: such deals are skipped." checked={s.createEntries} onChange={v => set({ createEntries: v })} />
          <Check label="Add the screen as a note" hint="The skill can write the note itself; otherwise verdict, summary and scores." checked={s.writeNote} onChange={v => set({ writeNote: v })} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="aff-list">Deal list id</label>
          <input id="aff-list" className={`${input} w-32`} value={s.listId ?? ''} onChange={e => set({ listId: Number(e.target.value) || null })} />
          <Button size="sm" variant="outline" disabled={busy || !s.listId} onClick={loadFields}>Load its fields</Button>
          <span className="text-xs text-muted-foreground">Uses your own Affinity key.</span>
        </div>

        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            Fields the screen fills: the name of a value your skill returns under <code>affinity</code> (for example
            <code> pass_reason</code>), and the Affinity field it goes in. Dropdown values are matched to the field&apos;s options.
          </p>
          {mapRows.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <input className={`${input} w-44`} placeholder="Screen value name" value={r.key} onChange={e => setMapRows(rows => rows.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
              <FieldPick fields={fields} id={`aff-map-${i}`} value={Number(r.fieldId) || null} onChange={v => setMapRows(rows => rows.map((x, j) => (j === i ? { ...x, fieldId: v ? String(v) : '' } : x)))} />
              <Button size="sm" variant="ghost" onClick={() => setMapRows(rows => rows.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
            </div>
          ))}
          <Button size="sm" variant="outline" onClick={() => setMapRows(rows => [...rows, { key: '', fieldId: '' }])}><Plus className="h-3.5 w-3.5" />Add a field</Button>
        </div>

        {s.createEntries && (
          <div className="space-y-2 border-t pt-3">
            <p className="text-xs text-muted-foreground">For companies the app adds to the list:</p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs text-muted-foreground" htmlFor="aff-owner">Owner field</label>
              <FieldPick fields={fields} id="aff-owner" value={s.ownerFieldId} onChange={v => set({ ownerFieldId: v })} />
              <label className="text-xs text-muted-foreground" htmlFor="aff-status">Status field</label>
              <FieldPick fields={fields} id="aff-status" value={s.statusFieldId} onChange={v => set({ statusFieldId: v })} />
            </div>
            {s.statusFieldId && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[...BUILT_IN_SOURCES, ...sources.map(x => ({ key: `intake:${x.id}`, label: `Webhook: ${x.name}` }))].map(src => (
                  <label key={src.key} className="text-xs space-y-1">
                    <span>{src.label}</span>
                    {statusOptions.length ? (
                      <select className={`${input} w-full`} value={s.statusBySource[src.key] ?? ''} onChange={e => set({ statusBySource: { ...s.statusBySource, [src.key]: e.target.value } })}>
                        <option value="">{src.key === 'default' ? 'No status' : 'Same as any other source'}</option>
                        {statusOptions.map(o => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input className={`${input} w-full`} placeholder={`${fieldName(s.statusFieldId) ?? 'Status'} option`} value={s.statusBySource[src.key] ?? ''} onChange={e => set({ statusBySource: { ...s.statusBySource, [src.key]: e.target.value } })} />
                    )}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="aff-writer">Writer when the deal owner has no Affinity key</label>
          <select id="aff-writer" className={input} value={s.writerUserId ?? ''} onChange={e => set({ writerUserId: e.target.value || null })}>
            <option value="">Nobody (the write fails until the owner connects Affinity)</option>
            {members.map(m => <option key={m.userId} value={m.userId}>{m.email}</option>)}
          </select>
        </div>

        <div className="flex items-center gap-3">
          <Button size="sm" onClick={save} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}Save</Button>
          {msg && <span className={msg.ok ? 'text-sm text-muted-foreground' : 'text-sm text-destructive'}>{msg.text}</span>}
        </div>
      </div>
    </Section>
  )
}
