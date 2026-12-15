// Start a background worker NOW instead of waiting for the daily tick. Best-effort and
// fire-and-forget: we only need the request to reach the worker route (which then runs on its own
// function budget), so we start the fetch and stop waiting after a moment. A failure never throws,
// but it is logged ([kick] lines in the runtime logs): a kick that silently never arrived left
// queued work waiting a whole day for the tick. The daily /api/cron/tick is the safety net.

/** Every route under app/api/cron/ that a kick or the dispatcher may start. */
export const CRON_WORKERS = [
  'memo-agent-worker',
  'company-updates-ocr',
  'entity-documents-ocr',
  'deal-research',
  'company-updates-backfill',
  'document-hashes',
  'affinity-sync',
  'access-expiry',
  'ops-reminders',
  'company-followups',
  'deals-digest',
  'fee-periods',
  'recurring-entries',
  'crypto-wallet-sync',
  'company-news',
  'digests',
  'mailbox-sync',
] as const

export type CronWorker = typeof CRON_WORKERS[number]

export function cronBaseUrl(): string | null {
  const base = process.env.NEXT_PUBLIC_SITE_URL
    ?? process.env.NEXT_PUBLIC_APP_URL
    ?? process.env.VERCEL_PROJECT_PRODUCTION_URL
    ?? process.env.VERCEL_URL
  if (!base) return null
  return (base.startsWith('http') ? base : `https://${base}`).replace(/\/$/, '')
}

export async function kickCron(worker: CronWorker): Promise<void> {
  const secret = process.env.CRON_SECRET
  const base = cronBaseUrl()
  if (!secret || !base) {
    // Not configured (e.g. local dev): the daily tick handles it. Said out loud, because on a
    // deployment this means queued work waits for the tick.
    console.warn(`[kick] ${worker}: not sent (${!secret ? 'CRON_SECRET' : 'site URL'} not set)`)
    return
  }
  const target = `${base}/api/cron/${worker}`
  try {
    const res = await fetch(target, {
      headers: { authorization: `Bearer ${secret}` },
      // A redirect (another host, http to https, a login wall) would be followed without the
      // Authorization header and land on a 401. Stop at it and report it instead.
      redirect: 'manual',
      // We just need to trigger the invocation; abort our own wait quickly so the caller isn't
      // blocked on the worker's full run. The worker keeps running.
      signal: AbortSignal.timeout(1500),
    })
    // The worker answered within the wait, which a working kick rarely does: it either finished
    // straight away (an empty queue) or refused the request.
    const where = res.headers.get('location')
    const line = `[kick] ${worker}: ${res.status} from ${hostOf(target)}${where ? ` (redirects to ${hostOf(where)})` : ''}`
    if (res.ok) console.log(line)
    else console.error(line)
  } catch (err) {
    const name = (err as { name?: string })?.name
    if (name === 'TimeoutError' || name === 'AbortError') {
      // Expected: the worker is running on its own budget.
      console.log(`[kick] ${worker}: started on ${hostOf(target)} (stopped waiting after 1.5s)`)
    } else {
      // Unreachable: the daily tick will pick it up.
      console.error(`[kick] ${worker}: failed to reach ${hostOf(target)}: ${name ?? 'Error'} ${(err as Error)?.message ?? ''}`.trim())
    }
  }
}

/** The host only: never log the secret, a path with ids, or a query string. */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'an unparseable URL'
  }
}
