'use client'

// Each member's daily and weekly digests (lib/digest): each optional, each with its own events and
// its own channels (email, Slack). Over MCP the same settings are digest_settings / set_digest_settings,
// and `digest` returns either one on request.

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Section } from '@/components/settings/section'
import { WEEKDAYS, type DigestPeriod } from '@/lib/digest/events'

interface Setting { period: DigestPeriod; enabled: boolean; events: string[]; channels: string[]; weekday: number; lastSentOn: string | null }
interface Overview {
  daily: Setting
  weekly: Setting
  events: Array<{ key: string; label: string; description: string; kind: 'news' | 'status' }>
  slack: { configured: boolean; workspace: string | null; approvalsEnabled: boolean; linked: boolean }
  email: { configured: boolean }
}

const PERIOD_COPY: Record<DigestPeriod, { title: string; blurb: string }> = {
  daily: { title: 'Daily digest', blurb: 'Once a day: what happened since yesterday and what is waiting for you.' },
  weekly: { title: 'Weekly digest', blurb: 'Once a week: the week across what you can see.' },
}

export function DigestsSection() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const r = await fetch('/api/settings/digests')
    if (r.ok) setData(await r.json())
  }, [])
  useEffect(() => { void load() }, [load])

  const save = async (period: DigestPeriod, patch: Partial<Setting>) => {
    if (!data) return
    const before = data
    setError(null)
    setNote(null)
    setData({ ...data, [period]: { ...data[period], ...patch } })
    const res = await fetch('/api/settings/digests', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ period, ...patch }),
    })
    if (!res.ok) {
      setData(before)
      setError((await res.json().catch(() => ({}))).error ?? 'Could not save. Try again.')
    }
  }

  const sendNow = async (period: DigestPeriod) => {
    setBusy(`send-${period}`)
    setError(null)
    setNote(null)
    const res = await fetch('/api/settings/digests/test', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ period }),
    })
    const body = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) return setError(body.error ?? 'Could not send.')
    if (body.empty) return setNote('Nothing to report right now, so nothing was sent.')
    const parts = [body.emails ? 'an email' : null, body.slackMessages ? 'a Slack message' : null].filter(Boolean)
    setNote(parts.length ? `Sent ${parts.join(' and ')}.` : 'Nothing was sent.')
    if (body.problems?.length) setError(body.problems.join(' '))
    void load()
  }

  const slackLink = async (unlink: boolean) => {
    setBusy('slack')
    setError(null)
    setNote(null)
    const res = await fetch('/api/settings/digests/slack', { method: unlink ? 'DELETE' : 'POST' })
    const body = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) return setError(body.error ?? 'Could not link Slack.')
    setNote(unlink ? 'Slack unlinked.' : `Linked to ${body.slackName} in Slack.`)
    void load()
  }

  if (!data) return null

  const toggleIn = (list: string[], key: string, on: boolean) => (on ? Array.from(new Set([...list, key])) : list.filter(k => k !== key))

  return (
    <Section title="Digests">
      <p className="text-sm text-muted-foreground mb-4">
        A daily and a weekly summary, each optional. Pick what goes in each and how it reaches you. A digest with nothing in it is not sent.
        Your assistant can also fetch either one at any time over MCP.
      </p>

      {(['daily', 'weekly'] as const).map(period => {
        const s = data[period]
        return (
          <div key={period} className="rounded-card border p-4 mb-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{PERIOD_COPY[period].title}</p>
                <p className="text-xs text-muted-foreground">{PERIOD_COPY[period].blurb}</p>
              </div>
              <Switch
                aria-label={`Send me the ${period} digest`}
                checked={s.enabled}
                onCheckedChange={v => void save(period, { enabled: v, ...(v && s.channels.length === 0 ? { channels: ['email'] } : {}) })}
              />
            </div>

            {s.enabled && (
              <>
                <fieldset className="space-y-1.5">
                  <legend className="text-xs font-medium text-muted-foreground mb-1">What goes in it</legend>
                  {data.events.map(e => (
                    <label key={e.key} className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={s.events.includes(e.key)}
                        onChange={ev => void save(period, { events: toggleIn(s.events, e.key, ev.target.checked) })}
                      />
                      <span>
                        {e.label}
                        <span className="block text-xs text-muted-foreground">{e.description}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>

                <fieldset className="flex flex-wrap items-center gap-4">
                  <legend className="text-xs font-medium text-muted-foreground mb-1">How it reaches you</legend>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={s.channels.includes('email')}
                      onChange={ev => void save(period, { channels: toggleIn(s.channels, 'email', ev.target.checked) })} />
                    Email
                  </label>
                  <label className={`flex items-center gap-2 text-sm ${data.slack.configured ? '' : 'text-muted-foreground'}`}>
                    <input type="checkbox" disabled={!data.slack.configured} checked={s.channels.includes('slack')}
                      onChange={ev => void save(period, { channels: toggleIn(s.channels, 'slack', ev.target.checked) })} />
                    Slack direct message{!data.slack.configured && ' (an admin sets up Slack first)'}
                  </label>
                </fieldset>

                {period === 'weekly' && (
                  <div className="flex items-center gap-2">
                    <Label className="text-sm">Day</Label>
                    <Select value={String(s.weekday)} onValueChange={v => void save('weekly', { weekday: Number(v) })}>
                      <SelectTrigger className="h-8 w-40 text-sm"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {WEEKDAYS.map((d, i) => <SelectItem key={d} value={String(i)}>{d}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )}

                <div className="flex items-center gap-3">
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void sendNow(period)}>
                    {busy === `send-${period}` && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
                    Send me one now
                  </Button>
                  {s.lastSentOn && <span className="text-xs text-muted-foreground">Last sent {s.lastSentOn}</span>}
                </div>
              </>
            )}
          </div>
        )
      })}

      {data.slack.configured && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted-foreground">
            Slack{data.slack.workspace ? ` (${data.slack.workspace})` : ''}: {data.slack.linked ? 'linked by your email' : 'not linked yet'}.
            {data.slack.approvalsEnabled && ' Changes waiting for you come with Approve and Reject buttons.'}
          </span>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void slackLink(data.slack.linked)}>
            {busy === 'slack' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            {data.slack.linked ? 'Unlink Slack' : 'Link my Slack'}
          </Button>
        </div>
      )}

      {note && <p className="text-sm text-muted-foreground mt-2">{note}</p>}
      {error && <p className="text-sm text-destructive mt-2">{error}</p>}
    </Section>
  )
}
