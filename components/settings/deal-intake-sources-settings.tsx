'use client'

import { useEffect, useState } from 'react'
import { Copy, Loader2, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/settings/section'
import { INTAKE_FIELDS, INTAKE_FIELD_LABELS, guessKey, type FieldMap } from '@/lib/deals/intake/mapping'

/**
 * Intake webhooks: a URL another tool posts deals to (a form's script, an analysis tool, another
 * CRM), so they enter deal flow, the screen and the CRM write-back without a middleman service.
 * Admin-only: /api/settings/deal-intake-sources refuses non-admins.
 */

interface Source {
  id: string
  name: string
  fieldMap: FieldMap
  exclude: string[]
  defaultOwnerId: string | null
  active: boolean
  lastReceivedAt: string | null
  lastKeys: string[]
  recent: Array<{ id: string; status: string; error: string | null; company_name: string | null; deal_id: string | null; received_at: string }>
}
interface Member { userId: string; email: string }

const STATUS: Record<string, string> = { received: 'Received', created: 'Deal made', duplicate: 'Repeat, ignored', failed: 'Failed' }

export function DealIntakeSourcesSettings() {
  const [sources, setSources] = useState<Source[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [shownUrl, setShownUrl] = useState<{ id: string; url: string } | null>(null)
  const [openMap, setOpenMap] = useState<string | null>(null)
  const [draftMap, setDraftMap] = useState<FieldMap>({})
  const [draftExclude, setDraftExclude] = useState<string[]>([])

  async function load() {
    const [s, m] = await Promise.all([
      fetch('/api/settings/deal-intake-sources').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/settings/members').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    if (s?.sources) setSources(s.sources)
    if (m?.members) setMembers((m.members as Member[]).map(x => ({ userId: x.userId, email: x.email })))
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  async function call(method: string, body?: unknown, query = '') {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/settings/deal-intake-sources${query}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setError(data.error ?? 'Could not save'); return null }
      await load()
      return data
    } finally {
      setBusy(false)
    }
  }

  async function create() {
    const data = await call('POST', { name: newName || 'Intake webhook' })
    if (data?.url) { setShownUrl({ id: data.source.id, url: data.url }); setNewName('') }
  }

  async function rotate(id: string) {
    const data = await call('POST', { id, action: 'rotate' })
    if (data?.url) setShownUrl({ id, url: data.url })
  }

  if (loading) return null

  return (
    <Section title="Intake webhooks">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          A URL another tool posts deals to as JSON: a form&apos;s script, an analysis tool, another
          CRM. Each post becomes a deal like a forwarded pitch, is screened with your skill, and goes to
          the team member it names (or the default owner below). Everything in the post is kept on the
          deal as the source&apos;s report.
        </p>

        {sources.map(s => (
          <div key={s.id} className="rounded-card border p-3 space-y-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium">{s.name}{!s.active && <span className="ml-2 text-muted-foreground font-normal">(off)</span>}</div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => call('PATCH', { id: s.id, active: !s.active })}>
                  {s.active ? 'Turn off' : 'Turn on'}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => rotate(s.id)}>New URL</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => { setOpenMap(openMap === s.id ? null : s.id); setDraftMap(s.fieldMap); setDraftExclude(s.exclude ?? []) }}>
                  Fields
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => { if (confirm(`Delete ${s.name}? Its URL stops working.`)) call('DELETE', undefined, `?id=${s.id}`) }}>
                  Delete
                </Button>
              </div>
            </div>

            {shownUrl?.id === s.id && (
              <div className="rounded-md bg-muted p-2 space-y-1">
                <p className="text-xs">Copy this URL now; it is not shown again. Give it to the sending tool as its webhook.</p>
                <div className="flex items-center gap-2">
                  <code className="text-xs break-all flex-1">{shownUrl.url}</code>
                  <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(shownUrl.url)}><Copy className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs text-muted-foreground" htmlFor={`owner-${s.id}`}>Owner when the post names nobody</label>
              <select
                id={`owner-${s.id}`}
                className="rounded-md border bg-background px-2 py-1 text-sm"
                value={s.defaultOwnerId ?? ''}
                disabled={busy}
                onChange={e => call('PATCH', { id: s.id, defaultOwnerId: e.target.value || null })}
              >
                <option value="">The fund&apos;s default deal owner</option>
                {members.map(m => <option key={m.userId} value={m.userId}>{m.email}</option>)}
              </select>
            </div>

            {openMap === s.id && (() => {
              const keys = [...new Set([...(s.lastKeys ?? []), ...draftExclude])]
              const live = keys.filter(k => !draftExclude.includes(k))
              return (
                <div className="space-y-3 border-t pt-2">
                  <p className="text-xs text-muted-foreground">
                    Which field of the post holds each value: a key as it arrives (a form question&apos;s full title) or a path
                    such as <code>company.name</code>. Leave one blank to find it by its name or wording (company name,
                    website, email, a description, an id).
                    {keys.length === 0 && ' Send one test post and its fields are listed here to pick from.'}
                  </p>
                  <datalist id={`keys-${s.id}`}>{live.map(k => <option key={k} value={k} />)}</datalist>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {INTAKE_FIELDS.map(f => {
                      const auto = live.length ? guessKey(live, f) : undefined
                      return (
                        <label key={f} className="text-xs space-y-1">
                          <span>{INTAKE_FIELD_LABELS[f]}</span>
                          <input
                            className="w-full rounded-md border bg-background px-2 py-1 text-sm"
                            list={`keys-${s.id}`}
                            placeholder={auto ? `Found: ${auto}` : live.length ? 'Not found in the last post' : ''}
                            value={draftMap[f] ?? ''}
                            onChange={e => setDraftMap(d => ({ ...d, [f]: e.target.value }))}
                          />
                        </label>
                      )
                    })}
                  </div>
                  {keys.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">
                        Leave out: these fields are dropped from every post before it is stored, shown or screened.
                      </p>
                      <div className="max-h-48 overflow-y-auto space-y-0.5">
                        {keys.map(k => (
                          <label key={k} className="flex items-start gap-2 text-xs">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={draftExclude.includes(k)}
                              onChange={e => setDraftExclude(x => (e.target.checked ? [...x, k] : x.filter(y => y !== k)))}
                            />
                            <span>{k}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <Button size="sm" disabled={busy} onClick={async () => { if (await call('PATCH', { id: s.id, fieldMap: draftMap, exclude: draftExclude })) setOpenMap(null) }}>Save fields</Button>
                </div>
              )
            })()}

            <div className="text-xs text-muted-foreground">
              {s.lastReceivedAt ? <>Last post {new Date(s.lastReceivedAt).toLocaleString()}</> : 'No posts yet.'}
            </div>
            {s.recent.length > 0 && (
              <ul className="text-xs space-y-0.5">
                {s.recent.map(e => (
                  <li key={e.id} className="flex flex-wrap gap-2">
                    <span className="text-muted-foreground">{new Date(e.received_at).toLocaleString()}</span>
                    <span>{e.company_name ?? 'Unnamed'}</span>
                    <span className={e.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>{STATUS[e.status] ?? e.status}{e.error ? `: ${e.error}` : ''}</span>
                    {e.deal_id && <a className="underline" href={`/deals/${e.deal_id}`}>Open deal</a>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}

        <div className="flex flex-wrap items-center gap-2">
          <input
            className="rounded-md border bg-background px-3 py-1.5 text-sm"
            placeholder="Source name, e.g. Report webhook"
            value={newName}
            onChange={e => setNewName(e.target.value)}
          />
          <Button size="sm" onClick={create} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Add webhook
          </Button>
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </Section>
  )
}
