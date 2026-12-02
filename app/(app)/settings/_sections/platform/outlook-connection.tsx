'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { AlertCircle, Check, ChevronDown, Loader2 } from 'lucide-react'

export interface OutlookState {
  connected: boolean
  accountEmail: string | null
  sendAs: string | null
  hasCredentials: boolean
  clientId: string
  tenantId: string
}

const ERRORS: Record<string, string> = {
  admin_consent_required: 'Your organization only lets IT admins approve apps. Ask an admin to use "Admin approval" below, then connect again.',
  consent_denied: 'The Microsoft sign-in was cancelled or refused.',
  token_exchange_failed: 'Microsoft refused the sign-in. Check the client id, secret and tenant, then try again.',
  no_refresh_token: 'Microsoft returned no lasting sign-in. Make sure the app has the offline_access permission.',
  not_configured: 'Add the Microsoft app credentials first.',
  invalid_state: 'The sign-in expired or was started in another browser. Try again.',
  forbidden: 'Only an admin of this fund can connect Outlook.',
}

function SetupGuide() {
  const [open, setOpen] = useState(false)
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-xs text-muted-foreground hover:text-foreground underline">
        Setup guide
      </button>
    )
  }
  return (
    <div className="space-y-1.5">
      <button type="button" onClick={() => setOpen(false)} className="text-xs font-medium text-muted-foreground hover:text-foreground flex items-center gap-1">
        <ChevronDown className="h-3 w-3" /> Setup guide
      </button>
      <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal list-inside">
        <li>In the <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noopener noreferrer" className="underline">Microsoft Entra admin center</a>, open App registrations and choose New registration.</li>
        <li>Supported account types: accounts in this organizational directory only (or any organization, if several firms use this app).</li>
        <li>Redirect URI: platform <strong>Web</strong>, <code className="text-[11px] bg-muted px-1 rounded">{origin}/api/auth/microsoft/callback</code></li>
        <li>API permissions: Microsoft Graph, delegated: <code className="text-[11px] bg-muted px-1 rounded">Mail.Send</code>, <code className="text-[11px] bg-muted px-1 rounded">User.Read</code>, <code className="text-[11px] bg-muted px-1 rounded">offline_access</code>. Then Grant admin consent.</li>
        <li>Certificates &amp; secrets: add a client secret and copy its <strong>Value</strong> (not the secret id).</li>
        <li>Paste the Application (client) id, the secret and the Directory (tenant) id above, then Connect Outlook.</li>
      </ol>
      <p className="text-xs text-muted-foreground">
        Full steps, Send as and troubleshooting: <a href="https://github.com/tdavidson/portfolio/blob/main/DOCS.md#optional-outlook-microsoft-365" target="_blank" rel="noopener noreferrer" className="underline">Outlook setup in the docs</a>.
      </p>
    </div>
  )
}

export function OutlookConnectionUI({ state, onChanged }: { state: OutlookState; onChanged: () => void }) {
  const [editing, setEditing] = useState(!state.hasCredentials)
  const [clientId, setClientId] = useState(state.clientId)
  const [tenantId, setTenantId] = useState(state.tenantId)
  const [secret, setSecret] = useState('')
  const [sendAs, setSendAs] = useState(state.sendAs ?? '')
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => { setClientId(state.clientId); setTenantId(state.tenantId); setSendAs(state.sendAs ?? '') }, [state.clientId, state.tenantId, state.sendAs])

  // The callback returns here with ?outlook_connected=true or ?outlook_error=<code>.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const q = new URLSearchParams(window.location.search)
    const code = q.get('outlook_error')
    if (code) setError(ERRORS[code] ?? `Connecting Outlook failed (${code}).`)
    if (q.get('outlook_connected')) setNotice('Outlook connected.')
  }, [])

  const patch = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      throw new Error(data.error || 'Could not save')
    }
  }

  const saveCredentials = async () => {
    setSaving(true); setError(null)
    try {
      await patch({ microsoftClientId: clientId.trim(), microsoftTenantId: tenantId.trim(), ...(secret.trim() ? { microsoftClientSecret: secret.trim() } : {}) })
      setSecret(''); setEditing(false); onChanged()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save') }
    setSaving(false)
  }

  const saveSendAs = async () => {
    setBusy(true); setError(null)
    try { await patch({ outlookSendAs: sendAs.trim() }); setNotice('Saved.'); onChanged() } catch (e) { setError(e instanceof Error ? e.message : 'Could not save') }
    setBusy(false)
  }

  const disconnect = async () => {
    if (!confirm('Disconnect Outlook? Email set to send through Outlook stops until it is reconnected.')) return
    setBusy(true)
    await fetch('/api/settings/outlook', { method: 'DELETE' })
    setBusy(false)
    onChanged()
  }

  const tenantForConsent = (state.tenantId || 'organizations').trim()
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const consentUrl = state.clientId
    ? `https://login.microsoftonline.com/${encodeURIComponent(tenantForConsent === 'common' ? 'organizations' : tenantForConsent)}/adminconsent?client_id=${encodeURIComponent(state.clientId)}&redirect_uri=${encodeURIComponent(`${origin}/api/auth/microsoft/callback`)}`
    : null

  return (
    <div className="space-y-3">
      {error && (
        <div className="flex items-start gap-2 text-sm text-destructive">
          <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" /><span>{error}</span>
        </div>
      )}
      {notice && !error && <p className="text-xs text-success">{notice}</p>}

      {state.connected && (
        <div className="flex items-center gap-2 text-sm">
          <Check className="h-4 w-4 text-success shrink-0" />
          <span>Connected{state.accountEmail ? <> as <strong>{state.accountEmail}</strong></> : ''}.</span>
        </div>
      )}

      {editing ? (
        <div className="space-y-2">
          <p className="text-xs font-medium">Microsoft app credentials</p>
          <div>
            <Label>Application (client) id</Label>
            <Input value={clientId} onChange={e => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
          </div>
          <div>
            <Label>Client secret</Label>
            <Input type="password" value={secret} onChange={e => setSecret(e.target.value)} placeholder={state.hasCredentials ? '••••••••' : 'Secret value'} />
          </div>
          <div>
            <Label>Directory (tenant) id</Label>
            <p className="text-xs text-muted-foreground mb-1.5">Optional. Leave blank to allow any work or school account.</p>
            <Input value={tenantId} onChange={e => setTenantId(e.target.value)} placeholder="organizations" />
          </div>
          <SetupGuide />
          <div className="flex gap-2">
            <Button size="sm" onClick={saveCredentials} disabled={saving || !clientId.trim() || (!state.hasCredentials && !secret.trim())}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save credentials'}
            </Button>
            {state.hasCredentials && <Button size="sm" variant="outline" onClick={() => setEditing(false)}>Cancel</Button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground flex-1">Microsoft app credentials configured.</p>
          <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => setEditing(true)}>Update credentials</Button>
          {consentUrl && (
            <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => { window.location.href = consentUrl }}>Admin approval</Button>
          )}
          {state.connected && (
            <Button size="sm" variant="outline" disabled={busy} onClick={disconnect} className="text-sm h-7 text-destructive hover:text-destructive hover:bg-destructive-subtle">
              Disconnect
            </Button>
          )}
        </div>
      )}

      {state.hasCredentials && (
        <Button size="sm" onClick={() => { window.location.href = '/api/auth/microsoft' }}>
          {state.connected ? 'Reconnect Outlook' : 'Connect Outlook'}
        </Button>
      )}

      {state.connected && (
        <div className="space-y-1.5 pt-1">
          <Label>Send as (optional)</Label>
          <p className="text-xs text-muted-foreground">A shared mailbox the connected account has Send As rights on, such as a reporting inbox. Leave blank to send as {state.accountEmail ?? 'the connected account'}.</p>
          <div className="flex gap-2">
            <Input type="email" value={sendAs} onChange={e => setSendAs(e.target.value)} placeholder="reporting@yourfirm.example" />
            <Button size="sm" variant="outline" onClick={saveSendAs} disabled={busy || sendAs.trim() === (state.sendAs ?? '')}>Save</Button>
          </div>
        </div>
      )}
    </div>
  )
}
