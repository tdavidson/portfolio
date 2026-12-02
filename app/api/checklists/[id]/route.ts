import { NextRequest, NextResponse } from 'next/server'
import { outcomeResponse } from '@/lib/service-outcome'
import { canOnRecordType, readChecklist, reviewChecklist, runChecklistChecks, updateChecklistItem } from '@/lib/checklists'
import { checklistRouteContext } from '@/lib/checklists/http'

/**
 * One checklist (lib/checklists).
 *
 *   GET                                                      → the checklist with its items
 *   PATCH { item, status?, note?, evidence? }                → work one item
 *   POST  { action: 'run_checks' }                           → run its automatic checks again
 *   POST  { action: 'review', decision, comment?, acknowledge_open? }
 *
 * Ungated in route-domains.ts: the checklist's record type decides the area, checked in lib/checklists.
 */
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  return outcomeResponse(await readChecklist(c.admin, c.actor, id), checklist => ({
    checklist,
    canWork: canOnRecordType(c.actor.access, checklist.recordType, 'write'),
    me: c.actor.userId,
  }))
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await updateChecklistItem(c.admin, c.actor, { ...body, checklist_id: id }), checklist => ({ checklist }))
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const body = await req.json().catch(() => ({}))
  if (body?.action === 'run_checks') return outcomeResponse(await runChecklistChecks(c.admin, c.actor, id), checklist => ({ checklist }))
  if (body?.action === 'review') return outcomeResponse(await reviewChecklist(c.admin, c.actor, { ...body, checklist_id: id }), checklist => ({ checklist }))
  return NextResponse.json({ error: "action must be 'run_checks' or 'review'" }, { status: 400 })
}
