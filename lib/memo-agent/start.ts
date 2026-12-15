// Start the memo-agent worker for a job that was just queued.
//
// In a request (a route handler, the MCP route) the worker drains the queue right here, after the
// response is sent (`after`), on this function's own time budget. Nothing travels over the
// network, so no secret, site URL or redirect can stop it. That network hop (lib/cron/kick.ts) is
// what left jobs queued until the daily tick. Outside a request (a script, a test) it falls back
// to the kick.
//
// A route that calls this needs `maxDuration = 300`, or the
// platform stops the drain mid-job; the worker's stale-job reaper then fails that job after 6m.

import { after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { drainMemoQueue } from './worker'
import { kickWorker } from './kick'

/** Stop claiming new jobs after this long; the job in hand finishes within maxDuration. */
export const IN_PROCESS_DRAIN_BUDGET_MS = 60_000

/**
 * A run started from a member's request takes only that member's fund's jobs (`fundId`), so a
 * click in one fund never processes another fund's work.
 */
export async function startMemoWorker(source: string, fundId: string): Promise<void> {
  try {
    after(() => runInProcess(source, fundId))
    console.log(`[memo-agent] (${source}) worker will run after the response`)
  } catch {
    // Outside a request there is no response to outlive: use the kick.
    await kickWorker()
  }
}

/** Never throws: it runs after the response, where nothing would catch it. */
export async function runInProcess(source: string, fundId: string): Promise<void> {
  try {
    const result = await drainMemoQueue(createAdminClient(), { budgetMs: IN_PROCESS_DRAIN_BUDGET_MS, source, fundId })
    console.log(`[memo-agent] (${source}) drained ${result.processed} job(s)${result.morePending ? ', more pending' : ''}`)
    // More left than one run takes: hand the rest to a fresh worker run. If that kick is lost, the
    // daily tick and the deal page's "Start now" still reach it.
    if (result.morePending) await kickWorker()
  } catch (err) {
    console.error(`[memo-agent] (${source}) in-process drain failed:`, err)
  }
}
