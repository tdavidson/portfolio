'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { useConfirm } from '@/components/confirm-dialog'
import { Section } from '@/components/settings/section'

type Provider = 'gmail' | 'outlook'
interface Connection {
  provider: Provider
  email: string
  status: 'active' | 'error' | 'disconnected'
  lastError: string | null
  lastSyncedAt: string | null
  messagesTaken: number
  backfillFrom: string | null
  backfillDoneAt: string | null
  pushActive: boolean
}
interface Status {
  enabled: boolean
  providers: Record<Provider, boolean>
  push: Record<Provider, boolean>
  connections: Connection[]
  fund?: (Connection & { userId: string })[]
}

const LABEL: Record<Provider, string> = { gmail: 'Gmail or Google Workspace', outlook: 'Microsoft 365 (Outlook)' }
const CONNECT: Record<Provider, string> = { gmail: '/api/mailbox/connect/google', outlook: '/api/mailbox/connect/microsoft' }

const ERRORS: Record<string, string> = {
  admin_consent_required: 'Your Microsoft 365 tenant lets only its admins approve apps. Ask your IT admin to grant consent for Mail.Read, then connect again.',
  consent_denied: 'The sign-in was cancelled.',
  scope_missing: 'Read access was not granted. Connect again and allow reading your mail.',
  no_refresh_token: 'The provider did not return a lasting sign-in. Remove the app from your account\'s connected apps and connect again.',
  turned_off: 'Mailbox reading is turned off for this fund.',
  not_configured: 'That sign-in is not set up for this fund yet.',
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : 'not yet'
}

/**
 * Mailbox reading (lib/mailbox): a member connects their own mailbox with read access, and mail
 * exchanged with portfolio companies arrives in Inbound without forwarding. Off by default: an
 * admin turns it on for the fund, and then each member decides for their own mailbox.
 */
export function MailboxReadingSection({ isAdmin }: { isAdmin: boolean }) {
  const confirm = useConfirm()
  const [status, setStatus] = useState<Status | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [months, setMonths] = useState<Record<Provider, number>>({ gmail: 3, outlook: 3 })

  const load = useCallback(async () => {
    const res = await fetch('/api/mailbox')
    if (res.ok) setStatus(await res.json())
  }, [])
  useEffect(() => {
    load()
    const q = new URLSearchParams(window.location.search)
    if (q.get('mailbox') === 'connected') setMessage('Mailbox connected. New portfolio mail is picked up from now on; read older mail below if you want it.')
    const code = q.get('mailbox_error')
    if (code) setError(ERRORS[code] ?? 'The mailbox could not be connected. Try again.')
  }, [load])

  async function call(key: string, url: string, init: RequestInit, done?: (d: any) => string | null) {
    setBusy(key); setError(null); setMessage(null)
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setError(d.error ?? 'That did not work. Try again.'); return }
    const note = done?.(d)
    if (note) setMessage(note)
    await load()
  }

  async function disconnect(p: Provider) {
    const ok = await confirm({
      title: 'Disconnect this mailbox?',
      description: 'It stops being read and the sign-in is revoked. Mail already picked up stays in Inbound.',
      confirmLabel: 'Disconnect',
      variant: 'destructive',
    })
    if (ok) await call(`disconnect-${p}`, `/api/mailbox?provider=${p}`, { method: 'DELETE' })
  }

  if (!status) return null
  const own = new Map(status.connections.map(c => [c.provider, c]))

  return (
    <div id="mailbox">
      <Section title="Mailbox reading">
        <p className="text-sm text-muted-foreground mb-3">
          Connect your own mailbox and mail you exchange with portfolio companies arrives in Inbound without forwarding. Only
          messages to or from a company contact, a company&apos;s own domain or an authorized sender are downloaded; the rest of
          your mail is never read beyond its sender and recipients, and nothing of it is kept.
        </p>

        {isAdmin && (
          <div className="flex items-center justify-between gap-4 rounded-lg border p-3 mb-4">
            <div>
              <Label htmlFor="mailbox-enabled" className="text-sm font-medium">Allow mailbox reading in this fund</Label>
              <p className="text-sm text-muted-foreground">Off by default. When on, each member chooses whether to connect their own mailbox.</p>
            </div>
            <Switch
              id="mailbox-enabled"
              checked={status.enabled}
              disabled={busy === 'switch'}
              onCheckedChange={v => call('switch', '/api/mailbox/settings', { method: 'PATCH', body: JSON.stringify({ enabled: v }) })}
            />
          </div>
        )}

        {!status.enabled && (
          <p className="text-sm text-muted-foreground">
            Mailbox reading is off for this fund.{!isAdmin && ' An admin can turn it on.'}
          </p>
        )}

        {status.enabled && (
          <div className="space-y-3">
            {(['gmail', 'outlook'] as Provider[]).map(p => {
              const c = own.get(p)
              return (
                <div key={p} className="rounded-lg border p-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">{LABEL[p]}</p>
                      {c ? (
                        <p className="text-sm text-muted-foreground">
                          {c.email} · last checked {when(c.lastSyncedAt)} · {c.messagesTaken} picked up
                          {c.pushActive ? ' · instant' : ' · daily'}
                        </p>
                      ) : !status.providers[p] ? (
                        <p className="text-sm text-muted-foreground">
                          {p === 'gmail' ? 'Google sign-in is not set up yet' : 'Microsoft sign-in is not set up yet'}
                          {isAdmin ? ' (Settings > Outbound email).' : '. Ask an admin.'}
                        </p>
                      ) : null}
                    </div>
                    {c ? (
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => call(`sync-${p}`, '/api/mailbox/sync', { method: 'POST' }, d => {
                          const r = (d.results ?? []).find((x: any) => x.provider === p)
                          return r ? (r.error ? null : `Looked at ${r.looked} messages, picked up ${r.taken}.${r.done ? '' : ' More to read on the next check.'}`) : null
                        })}>
                          {busy === `sync-${p}` && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Check now
                        </Button>
                        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => disconnect(p)}>Disconnect</Button>
                      </div>
                    ) : status.providers[p] ? (
                      <Button size="sm" asChild><a href={CONNECT[p]}>Connect</a></Button>
                    ) : null}
                  </div>
                  {c?.status === 'error' && c.lastError && <p className="text-sm text-destructive">{c.lastError}</p>}
                  {c && (
                    <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      {c.backfillFrom && (
                        <span>Older mail from {c.backfillFrom}: {c.backfillDoneAt ? 'read' : 'reading'}.</span>
                      )}
                      <span>Read older mail:</span>
                      <select
                        aria-label="How far back"
                        className="h-8 rounded-md border bg-background px-2 text-sm"
                        value={months[p]}
                        onChange={e => setMonths({ ...months, [p]: Number(e.target.value) })}
                      >
                        {[1, 3, 6, 12, 24].map(m => <option key={m} value={m}>{m} month{m === 1 ? '' : 's'}</option>)}
                      </select>
                      <Button size="sm" variant="outline" disabled={!!busy} onClick={() => call(`backfill-${p}`, '/api/mailbox/backfill', {
                        method: 'POST', body: JSON.stringify({ provider: p, months: months[p] }),
                      }, d => `Reading mail from ${d.from} in the background.`)}>Start</Button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {isAdmin && status.fund && status.fund.length > 0 && (
          <div className="mt-4">
            <p className="text-sm font-medium mb-1">Connected in this fund</p>
            <ul className="text-sm text-muted-foreground space-y-0.5">
              {status.fund.map(c => (
                <li key={`${c.userId}-${c.provider}`}>{c.email} ({c.provider === 'gmail' ? 'Gmail' : 'Outlook'}){c.status === 'error' ? ', needs reconnecting' : ''}</li>
              ))}
            </ul>
          </div>
        )}

        {message && <p className="text-sm text-success mt-3">{message}</p>}
        {error && <p className="text-sm text-destructive mt-3">{error}</p>}
      </Section>
    </div>
  )
}
