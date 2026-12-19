'use client'

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useConfirm } from '@/components/confirm-dialog'
import { Section } from '@/components/settings/section'

type Provider = 'gmail' | 'outlook'
interface Intake {
  provider: Provider
  email: string
  mailbox: string
  status: 'active' | 'error' | 'disconnected'
  lastError: string | null
  lastSyncedAt: string | null
  messagesTaken: number
  backfillFrom: string | null
  backfillDoneAt: string | null
  pushActive: boolean
}

const ERRORS: Record<string, string> = {
  admin_consent_required: 'Your Microsoft 365 tenant lets only its admins approve apps. Ask your IT admin to grant consent for Mail.Read and Mail.Read.Shared, then connect again.',
  shared_mailbox_denied: 'The account you signed in with cannot read that shared mailbox. Give it Read access (Full Access) to the mailbox in Microsoft 365, then connect again.',
  consent_denied: 'The sign-in was cancelled.',
  scope_missing: 'Read access was not granted. Connect again and allow reading mail.',
  no_refresh_token: 'The provider did not return a lasting sign-in. Remove the app from the account\'s connected apps and connect again.',
  not_configured: 'That sign-in is not set up for this fund yet (Settings > Outbound email).',
  forbidden: 'Only admins can connect the deal intake mailbox.',
}

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : 'not yet'
}

/**
 * The fund's deal intake mailbox (lib/mailbox, purpose 'intake'): a mailbox on the fund's own
 * domain, such as deals@, that the app reads in full. Pitches sent there go through the same
 * pipeline as mail to the inbound address, without a forward or a DNS change. Admins only.
 */
export function DealIntakeMailboxSection() {
  const confirm = useConfirm()
  const [intake, setIntake] = useState<Intake | null | undefined>(undefined)
  const [providers, setProviders] = useState<Record<Provider, boolean>>({ gmail: false, outlook: false })
  const [shared, setShared] = useState('')
  const [months, setMonths] = useState(3)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [i, m] = await Promise.all([fetch('/api/mailbox/intake'), fetch('/api/mailbox')])
    if (i.ok) setIntake((await i.json()).intake ?? null)
    if (m.ok) setProviders((await m.json()).providers ?? { gmail: false, outlook: false })
  }, [])
  useEffect(() => {
    load()
    const q = new URLSearchParams(window.location.search)
    if (q.get('intake') === 'connected') setMessage('Deal intake mailbox connected. New mail in it is picked up from now on; read older mail below if you want it.')
    const code = q.get('intake_error')
    if (code) setError(ERRORS[code] ?? 'The mailbox could not be connected. Try again.')
  }, [load])

  async function call(key: string, init: RequestInit, done?: (d: any) => string | null) {
    setBusy(key); setError(null); setMessage(null)
    const res = await fetch('/api/mailbox/intake', { ...init, headers: { 'Content-Type': 'application/json' } })
    const d = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setError(d.error ?? 'That did not work. Try again.'); return }
    const note = done?.(d)
    if (note) setMessage(note)
    await load()
  }

  async function disconnect() {
    const ok = await confirm({
      title: 'Disconnect the deal intake mailbox?',
      description: 'It stops being read. Mail already picked up stays in Inbound and Deals.',
      confirmLabel: 'Disconnect',
      variant: 'destructive',
    })
    if (ok) await call('disconnect', { method: 'DELETE' })
  }

  if (intake === undefined) return null
  const microsoftHref = `/api/mailbox/intake/connect/microsoft${shared.trim() ? `?shared=${encodeURIComponent(shared.trim())}` : ''}`

  return (
    <div id="deal-intake">
      <Section title="Deal intake mailbox">
        <p className="text-sm text-muted-foreground mb-3">
          Connect a mailbox on your own domain, such as deals@, and every message that arrives in it goes through deal intake,
          the same as mail sent to the inbound address. Nothing needs forwarding and your domain&apos;s mail records stay as
          they are. Use a mailbox only for pitches: everything in it is read.
        </p>

        {intake ? (
          <div className="rounded-lg border p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{intake.mailbox}</p>
                <p className="text-sm text-muted-foreground">
                  {intake.provider === 'gmail' ? 'Google' : 'Microsoft 365'}
                  {intake.mailbox !== intake.email ? ` · read as ${intake.email}` : ''}
                  {' · '}last checked {when(intake.lastSyncedAt)} · {intake.messagesTaken} picked up
                  {intake.pushActive ? ' · instant' : ' · daily'}
                </p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => call('sync', { method: 'POST', body: JSON.stringify({ action: 'sync' }) }, d => {
                  const r = (d.results ?? [])[0]
                  return r && !r.error ? `Looked at ${r.looked} messages, picked up ${r.taken}.${r.done ? '' : ' More to read on the next check.'}` : null
                })}>
                  {busy === 'sync' && <Loader2 className="h-3 w-3 animate-spin mr-1" />}Check now
                </Button>
                <Button size="sm" variant="ghost" disabled={!!busy} onClick={disconnect}>Disconnect</Button>
              </div>
            </div>
            {intake.status === 'error' && intake.lastError && <p className="text-sm text-destructive">{intake.lastError}</p>}
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {intake.backfillFrom && <span>Older mail from {intake.backfillFrom}: {intake.backfillDoneAt ? 'read' : 'reading'}.</span>}
              <span>Read older mail:</span>
              <select
                aria-label="How far back"
                className="h-8 rounded-md border bg-background px-2 text-sm"
                value={months}
                onChange={e => setMonths(Number(e.target.value))}
              >
                {[1, 3, 6, 12, 24].map(m => <option key={m} value={m}>{m} month{m === 1 ? '' : 's'}</option>)}
              </select>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => call('backfill', {
                method: 'POST', body: JSON.stringify({ action: 'backfill', months }),
              }, d => `Reading mail from ${d.from} in the background.`)}>Start</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border p-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">Google Workspace</p>
                <p className="text-sm text-muted-foreground">
                  {providers.gmail ? 'Sign in as the intake account itself (a Google Group has no mailbox to read).' : 'Google sign-in is not set up yet (Settings > Outbound email).'}
                </p>
              </div>
              {providers.gmail && <Button size="sm" asChild><a href="/api/mailbox/intake/connect/google">Connect</a></Button>}
            </div>
            <div className="rounded-lg border p-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Microsoft 365</p>
                  <p className="text-sm text-muted-foreground">
                    {providers.outlook
                      ? 'A shared mailbox needs no licence: name it, then sign in as someone with access to it. Leave it empty to sign in as the mailbox itself.'
                      : 'Microsoft sign-in is not set up yet (Settings > Outbound email).'}
                  </p>
                </div>
                {providers.outlook && <Button size="sm" asChild><a href={microsoftHref}>Connect</a></Button>}
              </div>
              {providers.outlook && (
                <div className="max-w-sm">
                  <Label htmlFor="intake-shared" className="text-sm">Shared mailbox (optional)</Label>
                  <Input id="intake-shared" type="email" placeholder="deals@fund.example" value={shared} onChange={e => setShared(e.target.value)} />
                </div>
              )}
            </div>
          </div>
        )}

        {message && <p className="text-sm text-success mt-3">{message}</p>}
        {error && <p className="text-sm text-destructive mt-3">{error}</p>}
      </Section>
    </div>
  )
}
