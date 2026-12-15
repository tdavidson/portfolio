import { after } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { runInProcess } from './start'
import { ACTIVE_RUN_MS, isStuckInQueue } from './stuck'

export type StartStuckOutcome =
  | { started: true; jobId: string }
  | { started: false; reason: 'nothing_queued' | 'just_queued' | 'run_active'; jobId?: string }

/**
 * Run the worker, in this request after its response, for a deal whose job is still queued past
 * STUCK_AFTER_MS. Used by "Start now" on the deal page (pressed, or on its own while the page is
 * open) and by diligence_job_status, so a follow-up job left queued when a run ran out of time
 * starts as soon as anyone looks at the deal.
 *
 * It does nothing while a run is already working on this fund's jobs, so it can't stack runs, and
 * the run takes only this fund's jobs, in queue order. The caller must allow `maxDuration = 300`.
 */
export async function startIfStuck(
  admin: SupabaseClient, fundId: string, dealId: string, source: string,
): Promise<StartStuckOutcome> {
  const db = admin as any
  const { data: job } = await db
    .from('memo_agent_jobs')
    .select('id, status, started_at, enqueued_at, payload')
    .eq('deal_id', dealId)
    .eq('fund_id', fundId)
    .eq('status', 'pending')
    .order('enqueued_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (!job) return { started: false, reason: 'nothing_queued' }
  if (!isStuckInQueue(job)) return { started: false, reason: 'just_queued', jobId: job.id }

  // Jobs waiting on a provider callback or the person's assistant (external_job_id set) are not a run.
  const { data: active } = await db
    .from('memo_agent_jobs')
    .select('id')
    .eq('fund_id', fundId)
    .eq('status', 'running')
    .is('external_job_id', null)
    .gt('started_at', new Date(Date.now() - ACTIVE_RUN_MS).toISOString())
    .limit(1)
    .maybeSingle()
  if (active) return { started: false, reason: 'run_active', jobId: job.id }

  after(() => runInProcess(source, fundId))
  return { started: true, jobId: job.id }
}
