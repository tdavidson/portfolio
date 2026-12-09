'use client'

// The Monday portfolio digest (lib/digest/weekly.ts): each member opts in for themselves.

import { useEffect, useState } from 'react'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Section } from '@/components/settings/section'

export function WeeklyDigestSection() {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void fetch('/api/settings/notifications').then(r => (r.ok ? r.json() : null)).then(d => setOn(d?.weeklyDigest === true))
  }, [])

  const change = async (v: boolean) => {
    setOn(v)
    setError(null)
    const res = await fetch('/api/settings/notifications', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ weeklyDigest: v }),
    })
    if (!res.ok) { setOn(!v); setError('Could not save. Try again.') }
  }

  return (
    <Section title="Weekly digest">
      <p className="text-sm text-muted-foreground mb-3">
        A Monday email covering the week across the companies you can see: new company updates and their headline figures, the
        largest KPI moves, unusual values waiting in Review, notes from the team and company news. No email in a week with nothing new.
      </p>
      <div className="flex items-center gap-2">
        <Switch id="weekly-digest" checked={on === true} disabled={on === null} onCheckedChange={v => void change(v)} />
        <Label htmlFor="weekly-digest">Send me the weekly digest</Label>
      </div>
      {error && <p className="text-sm text-destructive mt-2">{error}</p>}
    </Section>
  )
}
