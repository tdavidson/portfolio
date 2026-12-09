'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { CompanyContact } from '@/lib/companies/contacts'

/**
 * A company's contacts (docs/spec/portfolio-monitoring.md §2). Everyone sees the list; `canEdit`
 * adds an editor where contacts can be typed or pasted from a sheet. Data requests go to every
 * contact who reports metrics.
 */
export function CompanyContacts({ companyId, fallbackEmails, canEdit }: { companyId: string; fallbackEmails: string[]; canEdit: boolean }) {
  const [contacts, setContacts] = useState<CompanyContact[] | null>(null)
  const [editing, setEditing] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch(`/api/companies/${companyId}/contacts`)
    if (res.ok) setContacts(((await res.json()) as { contacts: CompanyContact[] }).contacts)
    // Before the migration is applied, show the plain contact emails as before.
    else setContacts(fallbackEmails.map(email => ({ email, name: null, title: null, isPrimary: false, reportsMetrics: true })))
  }, [companyId, fallbackEmails])

  useEffect(() => { void load() }, [load])

  const list = contacts ?? fallbackEmails.map(email => ({ email, name: null, title: null, isPrimary: false, reportsMetrics: true }))
  if (list.length === 0 && !canEdit) return null

  return (
    <div>
      <div className="flex items-center gap-2 mb-1">
        <h3 className="text-base font-medium text-muted-foreground">Contact{list.length === 1 ? '' : 's'}</h3>
        {canEdit && contacts && (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setEditing(true)}>
            {list.length ? 'Edit' : 'Add'}
          </Button>
        )}
      </div>
      {list.length === 0 ? (
        <p className="text-sm text-muted-foreground">No contacts yet. Data requests go to contacts who report metrics.</p>
      ) : (
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {list.map(c => (
            <p key={c.email} className="text-sm">
              {c.name && <span className="font-medium">{c.name} </span>}
              {c.title && <span className="text-muted-foreground">{c.title} · </span>}
              <a href={`mailto:${c.email}`} className="hover:underline">{c.email}</a>
              {c.isPrimary && <span className="text-xs text-muted-foreground"> · primary</span>}
              {!c.reportsMetrics && <span className="text-xs text-muted-foreground"> · not sent requests</span>}
            </p>
          ))}
        </div>
      )}
      {editing && contacts && (
        <ContactsEditor
          companyId={companyId}
          initial={contacts}
          onClose={() => setEditing(false)}
          onSaved={next => { setContacts(next); setEditing(false) }}
        />
      )}
    </div>
  )
}

function ContactsEditor({ companyId, initial, onClose, onSaved }: {
  companyId: string
  initial: CompanyContact[]
  onClose: () => void
  onSaved: (contacts: CompanyContact[]) => void
}) {
  const [rows, setRows] = useState<CompanyContact[]>(initial.length ? initial : [{ email: '', name: null, title: null, isPrimary: true, reportsMetrics: true }])
  const [pasted, setPasted] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = (i: number, patch: Partial<CompanyContact>) =>
    setRows(prev => prev.map((r, j) => (j === i ? { ...r, ...patch } : patch.isPrimary ? { ...r, isPrimary: false } : r)))

  const submit = async (body: object) => {
    setSaving(true)
    setError(null)
    const res = await fetch(`/api/companies/${companyId}/contacts`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError((data as { error?: string }).error ?? 'Could not save.'); return null }
    return data as { contacts: CompanyContact[]; skipped?: string[] }
  }

  const save = async () => {
    const out = await submit({ contacts: rows.filter(r => r.email.trim()) })
    if (out) onSaved(out.contacts)
  }

  const addPasted = async () => {
    const out = await submit({ pasted })
    if (!out) return
    setRows(out.contacts)
    setPasted('')
    if (out.skipped?.length) setError(`Skipped ${out.skipped.length} line${out.skipped.length === 1 ? '' : 's'} with no email address.`)
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Contacts</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_1.3fr_1fr_auto_auto_auto] gap-2 text-xs text-muted-foreground">
            <span>Name</span><span>Email</span><span>Title</span><span>Primary</span><span>Requests</span><span />
          </div>
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_1.3fr_1fr_auto_auto_auto] gap-2 items-center">
              <Input value={r.name ?? ''} onChange={e => set(i, { name: e.target.value })} placeholder="Jane Doe" />
              <Input value={r.email} onChange={e => set(i, { email: e.target.value })} placeholder="jane@acme.example" />
              <Input value={r.title ?? ''} onChange={e => set(i, { title: e.target.value })} placeholder="CFO" />
              <input type="radio" name="primary" className="justify-self-center" checked={r.isPrimary} onChange={() => set(i, { isPrimary: true })} aria-label="Primary contact" />
              <input type="checkbox" className="justify-self-center rounded border-input" checked={r.reportsMetrics} onChange={e => set(i, { reportsMetrics: e.target.checked })} aria-label="Sent data requests" />
              <Button variant="ghost" size="sm" className="h-8 w-8 p-0" onClick={() => setRows(prev => prev.filter((_, j) => j !== i))} aria-label="Remove">
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={() => setRows(prev => [...prev, { email: '', name: null, title: null, isPrimary: false, reportsMetrics: true }])}>
            <Plus className="h-3.5 w-3.5 mr-1" />Add contact
          </Button>
        </div>
        <div className="space-y-1 pt-2">
          <p className="text-xs text-muted-foreground">Or paste rows from a spreadsheet: name, email, title.</p>
          <textarea
            className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            rows={3}
            value={pasted}
            onChange={e => setPasted(e.target.value)}
          />
          <Button variant="outline" size="sm" disabled={!pasted.trim() || saving} onClick={addPasted}>Add pasted rows</Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
