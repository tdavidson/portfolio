'use client'

// The fund's Slack app (lib/slack): members' digests as Slack direct messages, and, when an admin
// turns it on, Approve and Reject buttons on staged changes. Admin only. Over MCP: slack_settings and
// set_slack_settings (the token and secret only ever go in here or the environment).

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Section } from '@/components/settings/section'

interface Status {
  configured: boolean
  source: 'settings' | 'environment' | null
  workspace: string | null
  teamId: string | null
  hasSigningSecret: boolean
  approvalsEnabled: boolean
  linkedMembers: number
  interactivityUrl: string | null
}

export function SlackSection() {
  const [status, setStatus] = useState<Status | null>(null)
  const [token, setToken] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void fetch('/api/settings/slack').then(r => (r.ok ? r.json() : null)).then(setStatus)
  }, [])

  const send = async (method: 'PATCH' | 'DELETE', body?: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/settings/slack', {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    })
    const data = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return setError(data.error ?? 'Could not save.')
    setStatus(data)
    setToken('')
    setSecret('')
  }

  if (!status) return null

  return (
    <Section title="Slack">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Lets members get their daily and weekly digests as Slack direct messages. Create a Slack app from the manifest in DOCS.md
          (&ldquo;Optional: Slack&rdquo;), install it to your workspace, and paste its bot token and signing secret here.
          Members link themselves by email in their own Digests settings.
        </p>

        <p className="text-sm">
          {status.configured
            ? <>Connected{status.workspace ? <> to <strong>{status.workspace}</strong></> : ''}{status.source === 'environment' ? ' (from SLACK_BOT_TOKEN)' : ''}. {status.linkedMembers} member{status.linkedMembers === 1 ? '' : 's'} linked.</>
            : 'Not connected.'}
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="slack-token">Bot token</Label>
            <Input id="slack-token" type="password" autoComplete="off" placeholder={status.source === 'settings' ? 'Saved (paste to replace)' : 'xoxb-…'}
              value={token} onChange={e => setToken(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="slack-secret">Signing secret</Label>
            <Input id="slack-secret" type="password" autoComplete="off" placeholder={status.hasSigningSecret ? 'Saved (paste to replace)' : 'From Basic Information'}
              value={secret} onChange={e => setSecret(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy || (!token.trim() && !secret.trim())}
            onClick={() => void send('PATCH', { ...(token.trim() ? { botToken: token } : {}), ...(secret.trim() ? { signingSecret: secret } : {}) })}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}Save
          </Button>
          {status.configured && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void send('PATCH', { refresh: true })}>Check connection</Button>
          )}
          {status.source === 'settings' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void send('DELETE')}>Disconnect</Button>
          )}
        </div>

        <div className="rounded-card border p-3 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Approve from Slack</p>
              <p className="text-xs text-muted-foreground">
                Changes waiting for a person carry Approve and Reject buttons in Slack digests, decided under the same rules as Approvals:
                members decide only what they staged, admin-only changes need an admin, and publishing to LPs is still approved in the app.
                A press counts only while the person&apos;s Slack email matches their account email.
              </p>
            </div>
            <Switch aria-label="Approve from Slack" checked={status.approvalsEnabled} disabled={busy || !status.configured || !status.hasSigningSecret}
              onCheckedChange={v => void send('PATCH', { approvalsEnabled: v })} />
          </div>
          {status.interactivityUrl && (
            <p className="text-xs text-muted-foreground">
              In the Slack app, under Interactivity &amp; Shortcuts, set the request URL to <code className="break-all">{status.interactivityUrl}</code>.
            </p>
          )}
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </Section>
  )
}
