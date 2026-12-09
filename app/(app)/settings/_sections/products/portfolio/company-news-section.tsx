'use client'

// Company news (lib/companies/news.ts): the fund-wide switch and the monthly token cap. Off by
// default; when on, the daily job looks up news for companies that have a website.

import { useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Section } from '@/components/settings/section'

export function CompanyNewsSection({ enabled, cap, isAdmin, onSaved }: {
  enabled: boolean; cap: number | null; isAdmin: boolean; onSaved: () => void
}) {
  const [on, setOn] = useState(enabled)
  const [capText, setCapText] = useState(cap == null ? '' : String(cap))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true)
    setError(null)
    const res = await fetch('/api/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) })
    setSaving(false)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Could not save.')
      return false
    }
    setSaved(true)
    setTimeout(() => setSaved(false), 2000)
    onSaved()
    return true
  }

  return (
    <Section title="Company news">
      <p className="text-sm text-muted-foreground mb-3">
        Once a week per company, look up what each company announced (funding, launches, customers, leadership, risk) using the
        fund&apos;s AI provider with web search. Shown on each company page and the Portfolio page, with a link to every source.
        A company needs a website to be followed, and can be left out on its page. Needs an Anthropic model for portfolio features.
      </p>
      <div className="flex items-center gap-2 mb-3">
        <Switch id="company-news" checked={on} disabled={!isAdmin || saving}
          onCheckedChange={async v => { setOn(v); if (!(await save({ companyNewsEnabled: v }))) setOn(!v) }} />
        <Label htmlFor="company-news">Look up company news</Label>
      </div>
      <div className="flex items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="company-news-cap">Monthly token cap</Label>
          <Input id="company-news-cap" inputMode="numeric" className="w-40 tabular-nums" value={capText} disabled={!isAdmin}
            placeholder="No cap" onChange={e => setCapText(e.target.value.replace(/[^\d]/g, ''))} />
        </div>
        <Button size="sm" variant="outline" disabled={!isAdmin || saving}
          onClick={() => void save({ companyNewsMonthlyTokenCap: capText === '' ? null : Number(capText) })}>
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : saved ? <Check className="h-3.5 w-3.5" /> : 'Save cap'}
        </Button>
      </div>
      {error && <p className="text-sm text-destructive mt-2">{error}</p>}
    </Section>
  )
}
