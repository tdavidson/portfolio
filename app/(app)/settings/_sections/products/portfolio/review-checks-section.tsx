'use client'

import { useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { Section } from '@/components/settings/section'

/** Unusual-value checks on extracted KPIs (docs/spec/portfolio-monitoring.md §1). */
export function ReviewChecksSection({ enabled, onSaved }: { enabled: boolean; onSaved: () => void }) {
  const [on, setOn] = useState(enabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (next: boolean) => {
    setOn(next)
    setSaving(true)
    setError(null)
    const res = await fetch('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unusualValueChecks: next }),
    })
    setSaving(false)
    if (res.ok) onSaved()
    else {
      setOn(!next)
      setError('Could not save. Try again.')
    }
  }

  return (
    <Section title="Review checks">
      <label className="flex items-start gap-3 text-sm">
        <Switch checked={on} disabled={saving} onCheckedChange={save} className="mt-0.5" />
        <span>
          <span className="font-medium">Flag unusual values</span>
          <span className="block text-xs text-muted-foreground mt-0.5">
            When a reported figure is far from the company&apos;s previous period (a units slip, a change of sign,
            three times higher or lower, or a percentage moving 50 points), it is saved as usual and also sent to
            Review for a second look.
          </span>
        </span>
      </label>
      {error && <p className="text-sm text-destructive mt-2">{error}</p>}
    </Section>
  )
}
