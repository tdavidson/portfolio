import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { loadCompleteness } from '@/lib/requests/completeness'
import { lastEndedQuarter } from '@/lib/requests/response-status'
import { isoDate } from '@/lib/reminders/dates'

/** Which metrics each company has sent for a quarter: ?year=2026&quarter=3 (default the last ended quarter). */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return NextResponse.json({ error: 'No fund found' }, { status: 403 })

  const fallback = lastEndedQuarter(isoDate(new Date()))
  const year = Number(req.nextUrl.searchParams.get('year') ?? fallback.year)
  const quarter = Number(req.nextUrl.searchParams.get('quarter') ?? fallback.quarter)
  if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
    return NextResponse.json({ error: 'Invalid quarter' }, { status: 400 })
  }
  try {
    return NextResponse.json(await loadCompleteness(admin, scope.access.fundId, { year, quarter }, scope.companyIds))
  } catch (err) {
    console.error('[requests-completeness]', err)
    return NextResponse.json({ error: 'Could not load the grid.' }, { status: 500 })
  }
}
