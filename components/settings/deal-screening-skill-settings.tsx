'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Section } from '@/components/settings/section'
import { stripTopFolder, type SkillFile } from '@/lib/deals/screening/skill'

/**
 * The fund's own deal screening skill (a SKILL.md, or a skill folder as a .zip), run on every new
 * inbound deal whatever door it came in by, and the default owner of a pitch no team member sent on.
 * Admin-only like the rest of this block: /api/settings/deal-screening-skill refuses non-admins.
 */

interface SkillInfo {
  version: number
  name: string
  description: string | null
  files: Array<{ path: string; size: number }>
  hasScripts: boolean
  createdAt: string
}

interface Member { userId: string; email: string }

const TEXT_FILE = /\.(md|markdown|txt|json|ya?ml|csv|py|js|mjs|ts|sh|html|xml)$/i

async function readZip(file: File): Promise<{ skillMd: string | null; files: SkillFile[] }> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const entries: SkillFile[] = []
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir || !TEXT_FILE.test(path) || path.includes('__MACOSX/') || path.endsWith('.DS_Store')) continue
    entries.push({ path, content: await entry.async('string') })
  }
  return stripTopFolder(entries)
}

export function DealScreeningSkillSettings() {
  const [skill, setSkill] = useState<SkillInfo | null>(null)
  const [defaultOwnerId, setDefaultOwnerId] = useState<string>('')
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  async function load() {
    const [s, m] = await Promise.all([
      fetch('/api/settings/deal-screening-skill').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/settings/members').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    if (s) {
      setSkill(s.skill ?? null)
      setDefaultOwnerId(s.defaultOwnerId ?? '')
    }
    if (m?.members) setMembers((m.members as Member[]).map(x => ({ userId: x.userId, email: x.email })))
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function send(method: 'PUT' | 'DELETE', body?: unknown) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/settings/deal-screening-skill', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Could not save')
        return false
      }
      await load()
      return true
    } finally {
      setBusy(false)
    }
  }

  async function upload(file: File) {
    setError(null)
    let skillMd: string | null
    let files: SkillFile[] = []
    if (/\.zip$/i.test(file.name)) {
      try {
        ({ skillMd, files } = await readZip(file))
      } catch {
        setError('That zip could not be read.')
        return
      }
      if (!skillMd) {
        setError('The zip has no SKILL.md at the top of the skill folder.')
        return
      }
    } else {
      skillMd = await file.text()
    }
    if (await send('PUT', { skillMd, files })) setNotice('Saved. New deals are screened with this version.')
  }

  async function saveOwner(id: string) {
    setDefaultOwnerId(id)
    if (await send('PUT', { defaultOwnerId: id || null })) setNotice('Default owner saved.')
  }

  if (loading) return null

  return (
    <Section title="Screening skill">
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Upload the screening skill your team uses in Claude (its SKILL.md, or the skill folder as a
          .zip). Every new deal is screened with it, whether it was forwarded by email, sent through
          the submission form, or added in the app or over MCP. The screen shows on the deal page,
          and its fit score files the deal on the usual scale.
        </p>

        {skill ? (
          <div className="rounded-card border p-3 text-sm space-y-1">
            <div className="font-medium">{skill.name} <span className="text-muted-foreground font-normal">· version <span className="tabular-nums">{skill.version}</span></span></div>
            {skill.description && <p className="text-muted-foreground">{skill.description}</p>}
            {skill.files.length > 0 && (
              <p className="text-xs text-muted-foreground">Also: {skill.files.map(f => f.path).join(', ')}</p>
            )}
            {skill.hasScripts && (
              <p className="text-xs text-muted-foreground">
                This skill has scripts. They run when deal analysis uses Anthropic (in Anthropic&apos;s code
                execution container); on another provider the skill runs from its instructions alone.
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm">No screening skill yet: new deals get the standard thesis-fit analysis only.</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={input}
            type="file"
            accept=".md,.markdown,.zip,text/markdown,application/zip"
            className="hidden"
            onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }}
          />
          <Button size="sm" onClick={() => input.current?.click()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {skill ? 'Upload a new version' : 'Upload skill'}
          </Button>
          {skill && (
            <Button size="sm" variant="outline" disabled={busy} onClick={async () => { if (await send('DELETE')) setNotice('Screening turned off.') }}>
              Turn off
            </Button>
          )}
        </div>

        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="deal-default-owner">Default deal owner</label>
          <select
            id="deal-default-owner"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            value={defaultOwnerId}
            disabled={busy}
            onChange={e => saveOwner(e.target.value)}
          >
            <option value="">Nobody (unassigned)</option>
            {members.map(m => <option key={m.userId} value={m.userId}>{m.email}</option>)}
          </select>
          <p className="text-xs text-muted-foreground">
            A deal belongs to the team member it came to: whoever forwarded the email or added it.
            Pitches sent straight to the inbound address or through the submission form go to this person.
          </p>
        </div>

        {notice && <p className="text-xs text-success">{notice}</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </Section>
  )
}
