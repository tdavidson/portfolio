import { NextRequest } from 'next/server'
import { outcomeResponse } from '@/lib/service-outcome'
import { RECORD_TYPE_META, readableRecordTypes, writableRecordTypes } from '@/lib/checklists'
import { CHECKS } from '@/lib/checklists/check-catalogue'
import { STARTERS } from '@/lib/checklists/starters'
import { listTemplates, saveTemplate } from '@/lib/checklists/templates'
import { checklistRouteContext } from '@/lib/checklists/http'

/**
 * The fund's checklist templates (lib/checklists/templates.ts).
 *
 *   GET  ?record_type=&archived=1   → templates, the automatic checks, the generic starters
 *   POST { id?, record_type, name, description?, items?, from_starter?, auto_attach?, archived? }
 *
 * Ungated in route-domains.ts: a template's area is its record type's, checked in lib/checklists
 * (read to see it, write to save it).
 */
export async function GET(req: NextRequest) {
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const p = req.nextUrl.searchParams
  const readable = readableRecordTypes(c.actor.access)
  return outcomeResponse(
    await listTemplates(c.admin, c.actor.access, { recordType: p.get('record_type') || undefined, includeArchived: p.get('archived') === '1' }),
    templates => ({
      templates,
      recordTypes: readable.map(key => ({ key, label: RECORD_TYPE_META[key].label, subject: RECORD_TYPE_META[key].subject })),
      writable: writableRecordTypes(c.actor.access),
      checks: CHECKS.filter(ch => ch.recordTypes.some(t => readable.includes(t))),
      starters: STARTERS.filter(s => readable.includes(s.recordType)),
    }),
  )
}

export async function POST(req: NextRequest) {
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await saveTemplate(c.admin, c.actor.access, c.actor.userId, body), template => ({ template }))
}
