import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { rateLimit } from '@/lib/rate-limit'
import { statementWorkbookDocument } from '@/lib/reports/statement-workbook-document'

// GET — the statement package as a multi-tab .xlsx workpaper. Same params, same
// gating, and the SAME computed package as /api/accounting/statements — this route
// only changes the serialization (workbook instead of JSON). The workbook itself is
// built in lib/reports/statement-workbook-document.ts, shared with the assistant's download link.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group

  // Building a workbook is heavier than the JSON path; cap it like the LP export.
  const limited = await rateLimit({ key: `statements-export:${user.id}`, limit: 20, windowSeconds: 300 })
  if (limited) return limited

  const doc = await statementWorkbookDocument(admin, gate.fundId, group, req.nextUrl.searchParams)
  return new NextResponse(new Uint8Array(doc.body), {
    headers: {
      'Content-Type': doc.contentType,
      'Content-Disposition': `attachment; filename="${doc.fileName}"`,
    },
  })
}
