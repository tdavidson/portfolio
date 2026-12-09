'use client'

// Follow-up emails to companies that haven't answered the latest data request. Off until an admin
// turns it on; the subject, text, schedule and copies are the fund's own. "Send now" goes through a
// review step that shows every email before anything is sent.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { AlertCircle, Check, Loader2 } from 'lucide-react'
import { formatDueDate, followupSchedule, type FollowupSettings, type FollowupStep } from '@/lib/requests/followups'

interface CompanyRow {
  id: string
  name: string
  emails: string[]
  status: 'yes' | 'no' | 'na' | 'waived'
  outstanding: boolean
  missingMetrics?: string[]
  sent: { step: string; sentAt: string; error: string | null }[]
  dueNow: FollowupStep[]
  next: FollowupStep | null
}

interface State {
  enabled: boolean
  settings: FollowupSettings
  provider: string | null
  request: { id: string; period: string; dueDate: string | null; sentAt: string | null } | null
  schedule: FollowupStep[]
  companies: CompanyRow[]
  today: string
}

interface PreviewEmail { companyId: string; company: string; to: string; cc: string | null; bcc: string | null; subject: string; text: string }

const STATUS_LABEL: Record<CompanyRow['status'], string> = { yes: 'Responded', no: 'Waiting', na: 'Not applicable', waived: 'Stopped' }

function shortDate(iso: string): string {
  return formatDueDate(iso.slice(0, 10)).replace(/, \d{4}$/, '')
}

function stepLabel(step: string): string {
  if (step.startsWith('manual:')) return 'sent by hand'
  if (step === 'd0') return 'due date'
  if (step.startsWith('b')) return `${step.slice(1)}d before`
  if (step.startsWith('o')) return `overdue #${step.slice(1)}`
  return step
}

const textareaClass = 'flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring leading-relaxed'

export function FollowupsCard({ hasEmailProvider }: { hasEmailProvider: boolean }) {
  const [state, setState] = useState<State | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draft, setDraft] = useState<FollowupSettings | null>(null)
  const [daysText, setDaysText] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [preview, setPreview] = useState<PreviewEmail[] | null>(null)
  const [busy, setBusy] = useState<'preview' | 'test' | 'send' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const apply = useCallback((s: State) => {
    setState(s)
    setDraft(s.settings)
    setDaysText(s.settings.daysBefore.join(', '))
    setDueDate(s.request?.dueDate ?? '')
    setSelected(new Set(s.companies.filter(c => c.outstanding).map(c => c.id)))
  }, [])

  const load = useCallback(async () => {
    const res = await fetch('/api/requests/followups')
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { setLoadError(data.error || 'Could not load follow-ups'); return }
    apply(data)
  }, [apply])

  useEffect(() => { load() }, [load])

  // Cheap enough to work out on every render: the days as typed, and the schedule with the unsaved
  // edits, so the dates update as you type.
  const parsedDays = (() => {
    const nums = daysText.split(/[,\s]+/).filter(Boolean).map(Number)
    return nums.every(n => Number.isInteger(n) && n >= 1 && n <= 60) ? Array.from(new Set(nums)).sort((a, b) => b - a) : null
  })()
  const liveSchedule = draft && state?.request && dueDate && parsedDays
    ? followupSchedule({ ...draft, daysBefore: parsedDays }, dueDate, state.request.sentAt?.slice(0, 10) ?? null)
    : []

  if (loadError) {
    return (
      <div className="rounded-card border bg-card p-5">
        <h2 className="text-base font-medium mb-1">Follow-up emails</h2>
        <p className="text-sm text-destructive">{loadError}</p>
      </div>
    )
  }
  if (!state || !draft) return null

  const patch = async (body: Record<string, unknown>) => {
    setError(null)
    const res = await fetch('/api/requests/followups', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { setError(data.error || 'Could not save'); return false }
    apply(data)
    return true
  }

  const toggle = async (enabled: boolean) => {
    setSaving(true)
    await patch({ enabled })
    setSaving(false)
  }

  const save = async () => {
    if (!parsedDays) { setError('Days before the due date must be whole numbers from 1 to 60, separated by commas.'); return }
    setSaving(true)
    const ok = await patch({
      subject: draft.subject,
      body: draft.body,
      daysBefore: parsedDays,
      onDueDate: draft.onDueDate,
      overdueEveryDays: draft.overdueEveryDays,
      maxOverdue: draft.maxOverdue,
      cc: draft.cc ?? '',
      bcc: draft.bcc ?? '',
      chasePartial: draft.chasePartial,
      replyInThread: draft.replyInThread,
      ...(state.request && dueDate !== (state.request.dueDate ?? '') ? { dueDate } : {}),
    })
    setSaving(false)
    if (ok) { setSaved(true); setTimeout(() => setSaved(false), 2000) }
  }

  const dirty = JSON.stringify({ ...draft, daysBefore: parsedDays }) !== JSON.stringify(state.settings) || dueDate !== (state.request?.dueDate ?? '')
  const outstanding = state.companies.filter(c => c.outstanding)
  const chosen = outstanding.filter(c => selected.has(c.id))

  const send = async (kind: 'preview' | 'test' | 'send') => {
    setBusy(kind); setError(null); setNotice(null)
    const res = await fetch('/api/requests/followups/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyIds: chosen.map(c => c.id), ...(kind === 'preview' ? { preview: true } : kind === 'test' ? { test: true } : {}) }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { setError(data.error || 'Failed'); return }
    if (kind === 'preview') { setPreview(data.emails ?? []); return }
    if (kind === 'test') {
      setNotice(data.sent ? `Test sent to ${data.results?.[0]?.to ?? 'you'}.` : `Test failed: ${data.results?.[0]?.error ?? 'unknown error'}`)
      return
    }
    setPreview(null)
    setNotice(`${data.sent} sent${data.failed ? `, ${data.failed} failed` : ''}.`)
    load()
  }

  return (
    <div className="rounded-card border bg-card p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-medium">Follow-up emails</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Automatically remind companies that haven&apos;t responded to the latest request. Off unless you turn it on.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{state.enabled ? 'On' : 'Off'}</span>
          <Switch checked={state.enabled} disabled={saving || (!state.enabled && !hasEmailProvider)} onCheckedChange={toggle} aria-label="Send follow-ups automatically" />
        </div>
      </div>

      {!state.request ? (
        <p className="text-sm text-muted-foreground">Send a data request first. Follow-ups go to the companies that haven&apos;t answered it.</p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label>Following up on</Label>
            <p className="text-sm mt-1.5">{state.request.period} request{state.request.sentAt ? `, sent ${shortDate(state.request.sentAt)}` : ''}</p>
          </div>
          <div>
            <Label htmlFor="followup-due">Responses due</Label>
            <Input id="followup-due" type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
            {!dueDate && <p className="text-sm text-warning mt-1">Set a due date: the schedule counts from it.</p>}
          </div>
        </div>
      )}

      <div>
        <Label>Subject</Label>
        <Input value={draft.subject} onChange={e => setDraft({ ...draft, subject: e.target.value })} />
      </div>
      <div>
        <Label>Email text</Label>
        <textarea className={textareaClass} rows={9} value={draft.body} onChange={e => setDraft({ ...draft, body: e.target.value })} />
        <p className="text-xs text-muted-foreground mt-1">
          Plain text. Placeholders: {'{{company}}'}, {'{{period}}'}, {'{{dueDate}}'}, {'{{fund}}'}, and {'{{missingMetrics}}'} for the
          metrics the company has not sent yet for the period.
        </p>
      </div>

      <div className="space-y-2">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="rounded border-input mt-0.5" checked={draft.chasePartial} onChange={e => setDraft({ ...draft, chasePartial: e.target.checked })} />
          <span>
            Also follow up with companies that sent some metrics but not all
            <span className="block text-xs text-muted-foreground">Otherwise only companies that have sent nothing for the period get follow-ups.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="rounded border-input mt-0.5" checked={draft.replyInThread} onChange={e => setDraft({ ...draft, replyInThread: e.target.checked })} />
          <span>
            Send follow-ups as replies to the request email
            <span className="block text-xs text-muted-foreground">&quot;Re:&quot; the request&apos;s subject, in the same conversation, instead of the subject above.</span>
          </span>
        </label>
      </div>

      <div className="space-y-2">
        <Label>Schedule</Label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <p className="text-xs text-muted-foreground mb-1">Days before the due date</p>
            <Input value={daysText} onChange={e => setDaysText(e.target.value)} placeholder="e.g. 7, 2" />
          </div>
          <label className="flex items-center gap-2 text-sm sm:mt-5">
            <input type="checkbox" className="rounded border-input" checked={draft.onDueDate} onChange={e => setDraft({ ...draft, onDueDate: e.target.checked })} />
            On the due date
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>After the due date, every</span>
          <Input type="number" min={0} max={60} className="w-20" value={draft.overdueEveryDays}
            onChange={e => setDraft({ ...draft, overdueEveryDays: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />
          <span>days, up to</span>
          <Input type="number" min={0} max={10} className="w-20" value={draft.maxOverdue}
            onChange={e => setDraft({ ...draft, maxOverdue: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} />
          <span>times</span>
        </div>
        {liveSchedule.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Sends on: {liveSchedule.map(s => shortDate(s.date)).join(', ')}. Each company gets at most one email a day, and none once it has responded.
          </p>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <Label>CC</Label>
          <Input value={draft.cc ?? ''} onChange={e => setDraft({ ...draft, cc: e.target.value })} placeholder="Optional" />
        </div>
        <div>
          <Label>BCC</Label>
          <Input value={draft.bcc ?? ''} onChange={e => setDraft({ ...draft, bcc: e.target.value })} placeholder="Optional" />
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Button size="sm" onClick={save} disabled={saving || !dirty}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? <Check className="h-3.5 w-3.5" /> : 'Save'}
        </Button>
        {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
      </div>

      {error && (
        <p className="text-sm text-destructive flex items-center gap-2"><AlertCircle className="h-4 w-4 shrink-0" /> {error}</p>
      )}
      {notice && <p className="text-sm text-success">{notice}</p>}

      {state.request && state.companies.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm font-medium">Companies ({outstanding.length} still waiting)</p>
          <div className="border rounded-lg divide-y max-h-[360px] overflow-y-auto">
            {state.companies.map(c => (
              <label key={c.id} className={`flex items-start gap-3 px-3 py-2 ${c.outstanding ? 'cursor-pointer hover:bg-accent/50' : 'opacity-70'}`}>
                <input
                  type="checkbox"
                  className="rounded border-input mt-0.5"
                  disabled={!c.outstanding}
                  checked={c.outstanding && selected.has(c.id)}
                  onChange={() => setSelected(prev => { const n = new Set(prev); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n })}
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.emails.length ? STATUS_LABEL[c.status] : 'No contact email'}</span>
                  </div>
                  {c.outstanding && (c.missingMetrics?.length ?? 0) > 0 && (
                    <p className="text-xs text-muted-foreground">Missing: {c.missingMetrics!.join(', ')}</p>
                  )}
                  {c.sent.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Sent: {c.sent.map(x => `${shortDate(x.sentAt)} (${stepLabel(x.step)}${x.error ? ', failed' : ''})`).join('; ')}
                    </p>
                  )}
                </div>
                <span className="text-xs text-muted-foreground text-right whitespace-nowrap">
                  {c.outstanding
                    ? (c.dueNow.length && state.enabled ? 'Next run' : c.next && state.enabled ? `Next ${shortDate(c.next.date)}` : '')
                    : ''}
                </span>
              </label>
            ))}
          </div>

          {preview ? (
            <div className="rounded-lg border p-3 space-y-3">
              <p className="text-sm font-medium">Review: {preview.length} email{preview.length === 1 ? '' : 's'}</p>
              <div className="max-h-[320px] overflow-y-auto divide-y">
                {preview.map(p => (
                  <div key={p.companyId} className="py-2 space-y-1">
                    <p className="text-xs text-muted-foreground">To {p.to}{p.cc ? ` · Cc ${p.cc}` : ''}{p.bcc ? ` · Bcc ${p.bcc}` : ''}</p>
                    <p className="text-sm font-medium">{p.subject}</p>
                    <p className="text-xs whitespace-pre-wrap text-muted-foreground">{p.text}</p>
                  </div>
                ))}
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="destructive" onClick={() => send('send')} disabled={busy !== null || preview.length === 0}>
                  {busy === 'send' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : `Confirm, send ${preview.length} now`}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPreview(null)} disabled={busy !== null}>Cancel</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => send('test')} disabled={busy !== null || dirty || !hasEmailProvider}>
                {busy === 'test' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Send a test to me'}
              </Button>
              <Button size="sm" onClick={() => send('preview')} disabled={busy !== null || dirty || chosen.length === 0 || !hasEmailProvider}>
                {busy === 'preview' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : `Send follow-up now to ${chosen.length}`}
              </Button>
              {dirty && <span className="text-xs text-muted-foreground self-center">Save first to send.</span>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
