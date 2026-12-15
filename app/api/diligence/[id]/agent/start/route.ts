import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { startIfStuck } from '@/lib/memo-agent/start-stuck'

// The worker runs in this function after the response, so it needs the worker route's budget.
export const maxDuration = 300

/**
 * "Start now" on the deal page: run the memo-agent worker for a job that is still queued. Jobs
 * normally start the moment they are queued; this is the way out when one didn't.
 *
 * It refuses unless this deal has a job queued past STUCK_AFTER_MS, and while a run is already
 * working on this fund's jobs, so presses can't stack up runs. The run takes only this fund's jobs,
 * in queue order.
 */
export async function POST(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const { data: membership } = await admin
    .from('fund_members')
    .select('fund_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 403 })
  const fundId = (membership as any).fund_id as string

  const out = await startIfStuck(admin, fundId, params.id, 'start-now')
  if (!out.started) {
    const error = {
      nothing_queued: 'Nothing is queued on this deal.',
      just_queued: 'It was queued moments ago and should start on its own.',
      run_active: 'Another job is running for this fund; this one is next in line.',
    }[out.reason]
    return NextResponse.json({ error }, { status: 409 })
  }
  return NextResponse.json({ ok: true, job_id: out.jobId }, { status: 202 })
}
