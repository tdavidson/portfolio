// The memo-agent worker's queue drain, shared by every way it starts: the cron route (from the
// daily tick or a kick), in-process right after a job is queued (lib/memo-agent/start.ts), and the
// deal page's "Start now" button. Claims are row-locked (memo_agent_claim_next_job uses
// `for update skip locked`), so two drains running at once never take the same job.

import { createAdminClient } from '@/lib/supabase/admin'
import { isAwaitingCallback } from '@/lib/memo-agent/jobs/transcribe-job'
import { AWAITING_ASSISTANT_JOB, MODEL_JOB_KINDS, runJobHandler, type MemoJob } from '@/lib/memo-agent/jobs/dispatch'
import { ASSISTANT_RUNNER } from '@/lib/memo-agent/assistant-runner'
import { fundHasAIKey } from '@/lib/ai/keyless'
import { requestedAssistant } from '@/lib/memo-agent/run-on-assistant'

type Admin = ReturnType<typeof createAdminClient>

/**
 * Process jobs back-to-back until the queue is empty or the budget is spent. Because each stage
 * enqueues the next, one drain chains a whole pipeline. `budgetMs` is when to stop claiming new
 * jobs, not a hard stop: the job in hand finishes, so leave headroom below the caller's
 * maxDuration for one more job.
 *
 * `fundId` confines the run to one fund's jobs: required for runs started from a member's request
 * (lib/memo-agent/start.ts), so one fund's click never processes another fund's work. Only the cron
 * worker drains the whole queue.
 *
 * Returns `morePending` when it stopped on the budget, so the caller can start another run.
 */
export async function drainMemoQueue(
  admin: Admin,
  opts: { budgetMs?: number; source: string; fundId?: string },
): Promise<{ processed: number; morePending: boolean; error?: string }> {
  await reapStaleJobs(admin, opts.fundId)

  const DRAIN_BUDGET_MS = opts.budgetMs ?? 120_000
  const startedAt = Date.now()
  let processed = 0

  while (Date.now() - startedAt < DRAIN_BUDGET_MS) {
    const { data: claimed, error: claimErr } = await claimNext(admin, opts.fundId, opts.source)
    if (claimErr) {
      console.error(`[memo-agent-worker] (${opts.source}) claim error:`, claimErr)
      return { processed, morePending: false, error: 'claim failed' }
    }
    if (!claimed || !claimed.id) return { processed, morePending: false } // queue empty
    await processJob(admin, claimed as Job, opts.source)
    processed++
  }
  return { processed, morePending: true }
}

/** True when the fund-scoped claim function is not in the database yet (migration not pushed). */
export function isMissingFunction(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false
  return err.code === 'PGRST202' || err.code === '42883' || /could not find the function/i.test(err.message ?? '')
}

/**
 * The next pending job: of one fund when `fundId` is given, else of the whole queue. Before
 * 20261215150000_memo_agent_claim_for_fund.sql is pushed the fund-scoped function does not exist;
 * then it takes the next job of the whole queue, as every run did before, and says so in the logs.
 */
async function claimNext(admin: Admin, fundId: string | undefined, source: string): Promise<{ data: any; error: any }> {
  if (fundId) {
    const scoped = await (admin as any).rpc('memo_agent_claim_next_job_for_fund', { p_fund_id: fundId }) as { data: any; error: any }
    if (!isMissingFunction(scoped.error)) return scoped
    console.warn(`[memo-agent-worker] (${source}) memo_agent_claim_next_job_for_fund is missing (push the migration); claiming from the whole queue`)
  }
  return await (admin as any).rpc('memo_agent_claim_next_job') as { data: any; error: any }
}

/** Self-heal before claiming: only `fundId`'s jobs when given. */
async function reapStaleJobs(admin: Admin, fundId?: string): Promise<void> {
  const scope = <Q extends { eq: (c: string, v: string) => Q }>(q: Q): Q => (fundId ? q.eq('fund_id', fundId) : q)
  // Any job stuck in `running` past the function ceiling was killed
  // by Vercel mid-stage and will never finish on its own. Fail them so the UI
  // unblocks and the user can retry without manual DB edits. The cutoff has to
  // be at least the worker's maxDuration (300s in vercel.json) plus headroom,
  // or we'll kill jobs that are still alive — 6m gives a clean buffer.
  // Transcribe jobs with an external_job_id are legitimately awaiting a
  // provider callback and can take much longer than a Vercel function — they
  // get a separate, looser timeout below.
  const STALE_RUNNING_MS = 6 * 60 * 1000
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_MS).toISOString()
  await scope((admin as any)
    .from('memo_agent_jobs')
    .update({
      status: 'failed',
      error: 'killed: worker timed out (no progress for >6m)',
      finished_at: new Date().toISOString(),
      progress_message: 'killed: timeout',
    } as any)
    .eq('status', 'running')
    .is('external_job_id', null)
    .lt('started_at', staleCutoff))

  // Transcribe jobs stuck awaiting an external callback for >1h are presumed
  // lost (Deepgram didn't call back, our webhook 500'd, etc).
  const STALE_CALLBACK_MS = 60 * 60 * 1000
  const callbackCutoff = new Date(Date.now() - STALE_CALLBACK_MS).toISOString()
  await scope((admin as any)
    .from('memo_agent_jobs')
    .update({
      status: 'failed',
      error: 'killed: external callback never arrived (>1h)',
      finished_at: new Date().toISOString(),
      progress_message: 'killed: callback timeout',
    } as any)
    .eq('status', 'running')
    .not('external_job_id', 'is', null)
    // A job waiting for the person's assistant waits as long as it takes.
    .neq('external_job_id', ASSISTANT_RUNNER)
    .lt('started_at', callbackCutoff))
}

type Job = MemoJob

/** Run one claimed job and write its outcome back. Never throws. */
async function processJob(admin: Admin, job: Job, source: string): Promise<void> {
  console.log(`[memo-agent-worker] (${source}) claimed ${job.kind} job ${job.id} (deal ${job.deal_id})`)
  try {
    // Asked for the person's assistant, or no key: hand the job to the assistant instead of running
    // or failing it. It stays `running`, so
    // the deal page shows it in flight with this message, and nothing else starts on the deal.
    if (MODEL_JOB_KINDS.has(job.kind) && (requestedAssistant(job) || !(await fundHasAIKey(admin, job.fund_id)))) {
      await admin
        .from('memo_agent_jobs')
        .update({ external_job_id: ASSISTANT_RUNNER, progress_message: AWAITING_ASSISTANT_JOB } as any)
        .eq('id', job.id)
      return
    }

    const result = await runJobHandler(admin, job)

    // Async jobs that handed work to an external provider stay `running` until
    // the provider's webhook finishes them — leave their status untouched.
    if (isAwaitingCallback(result)) return

    await admin
      .from('memo_agent_jobs')
      .update({
        status: 'success',
        result: result as any,
        finished_at: new Date().toISOString(),
        progress_message: 'completed',
      })
      .eq('id', job.id)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[memo-agent-worker] ${job.kind} job ${job.id} failed:`, err)
    await markFailed(admin, job.id, message)
  }
}

async function markFailed(admin: Admin, id: string, error: string) {
  await admin
    .from('memo_agent_jobs')
    .update({
      status: 'failed',
      error,
      finished_at: new Date().toISOString(),
      progress_message: 'failed',
    })
    .eq('id', id)
}
