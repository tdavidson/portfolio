import { NextRequest } from 'next/server'
import { outcomeResponse } from '@/lib/service-outcome'
import { checklistAccessProblem, isRecordType, listChecklists, readableRecordTypes, startChecklist, writableRecordTypes } from '@/lib/checklists'
import { listSubjectCandidates } from '@/lib/checklists/subjects'
import { NextResponse } from 'next/server'
import { checklistRouteContext } from '@/lib/checklists/http'

/**
 * Checklists on the fund's records (lib/checklists).
 *
 *   GET  ?candidates=<record_type>                            → what a checklist of that type could go on
 *   GET  ?record_type=&status=outstanding|open|approved|declined&subject_id=&vehicle=&period_end=&limit=
 *   POST { template_id, subject_id? | vehicle?, period_end? }   → start a checklist on a record
 *
 * Ungated in route-domains.ts: a checklist's area is its record's (accounting, LP capital or LP
 * relations), which lib/checklists checks per record type, as the checklist tools do.
 */
export async function GET(req: NextRequest) {
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const p = req.nextUrl.searchParams
  const candidates = p.get('candidates')
  if (candidates) {
    const denied = checklistAccessProblem(c.actor.access, { recordType: candidates, need: 'read' })
    if (denied || !isRecordType(candidates)) return NextResponse.json({ error: denied ?? 'Unknown record type.' }, { status: 403 })
    return NextResponse.json({ candidates: await listSubjectCandidates(c.admin, c.actor.access, candidates) })
  }
  return outcomeResponse(
    await listChecklists(c.admin, c.actor, {
      recordType: p.get('record_type') || undefined, status: p.get('status') || undefined,
      subjectId: p.get('subject_id') || undefined, vehicle: p.get('vehicle') || undefined,
      periodEnd: p.get('period_end') || undefined, limit: p.get('limit') || undefined,
    }),
    checklists => ({
      checklists,
      readable: readableRecordTypes(c.actor.access),
      writable: writableRecordTypes(c.actor.access),
    }),
  )
}

export async function POST(req: NextRequest) {
  const c = await checklistRouteContext()
  if ('error' in c) return c.error
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await startChecklist(c.admin, c.actor, body), checklist => ({ checklist }))
}
