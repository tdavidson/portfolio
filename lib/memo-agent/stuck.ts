// When a queued memo-agent job counts as stuck: shared by the deal page (which shows "Start now")
// and the start route (which refuses a press before then). No server imports: the client uses it.

/** A job still queued after this long missed its start. */
export const STUCK_AFTER_MS = 60_000

/** A job running longer than this without finishing is presumed dead (the worker's reaper fails it at 6m). */
export const ACTIVE_RUN_MS = 6 * 60_000

export function isStuckInQueue(
  job: { status: string; started_at: string | null; enqueued_at: string | null } | null | undefined,
  now = Date.now(),
): boolean {
  if (!job || job.status !== 'pending' || job.started_at || !job.enqueued_at) return false
  return now - new Date(job.enqueued_at).getTime() > STUCK_AFTER_MS
}
