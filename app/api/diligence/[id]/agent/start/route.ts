import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { runInProcess } from '@/lib/memo-agent/start'

// The worker runs in this function after the response, so it needs the worker route's budget.
export const maxDuration = 300

/**
 * "Start now" on the deal page: run the memo-agent worker for a job that is still queued. Jobs
 * normally start the moment they are queued; this is the way out when one didn't. It starts only
 * when this deal has a pending job, and the worker itself takes jobs in queue order.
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

  const { data: job } = await (admin as any)
    .from('memo_agent_jobs')
    .select('id')
    .eq('deal_id', params.id)
    .eq('fund_id', fundId)
    .eq('status', 'pending')
    .order('enqueued_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (!job) return NextResponse.json({ error: 'Nothing is queued on this deal.' }, { status: 409 })

  after(() => runInProcess('start-now'))
  return NextResponse.json({ ok: true, job_id: job.id }, { status: 202 })
}
