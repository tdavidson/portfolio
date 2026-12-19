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
  'deal-screen',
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
  return normalizeBaseUrl(base)
}

/**
 * The origin to send kicks to. A deployment answers http with a 308 to https, and a path with a
 * trailing slash with a 308 to the path without it; a kick stops at a redirect (it would drop the
 * Authorization header), so either one meant every kick died there. Use https for any host but a
 * local one, and drop trailing slashes.
 */
export function normalizeBaseUrl(base: string): string | null {
  const withScheme = /^https?:\/\//i.test(base.trim()) ? base.trim() : `https://${base.trim()}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    return null
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.local')
  if (url.protocol === 'http:' && !local) url.protocol = 'https:'
  const path = url.pathname.replace(/\/+$/, '')
  return `${url.protocol}//${url.host}${path}`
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
    const send = (url: string) => fetch(url, {
      headers: { authorization: `Bearer ${secret}` },
      // A redirect would be followed without the Authorization header and land on a 401. Stop at
      // it: one to the same host is retried once below, any other is reported.
      redirect: 'manual',
      // We just need to trigger the invocation; abort our own wait quickly so the caller isn't
      // blocked on the worker's full run. The worker keeps running.
      signal: AbortSignal.timeout(1500),
    })
    let res = await send(target)
    const firstHop = res.headers.get('location')
    const retry = res.status >= 300 && res.status < 400 && firstHop ? sameHostTarget(target, firstHop) : null
    if (retry) res = await send(retry)
    // The worker answered within the wait, which a working kick rarely does: it either finished
    // straight away (an empty queue) or refused the request.
    const where = res.headers.get('location')
    const line = `[kick] ${worker}: ${res.status} from ${hostOf(target)}` +
      `${retry ? ` after a redirect to ${describe(retry)}` : ''}${where ? ` (redirects to ${describe(where)})` : ''}`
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

/** The redirect target, when it is on the same host as the kick (safe to resend the secret to). */
function sameHostTarget(from: string, location: string): string | null {
  try {
    const a = new URL(from)
    const b = new URL(location, from)
    // Never resend the secret in the clear: only to https (or a local dev host).
    const secure = b.protocol === 'https:' || b.hostname === 'localhost' || b.hostname === '127.0.0.1'
    return a.host === b.host && secure ? b.toString() : null
  } catch {
    return null
  }
}

/** Scheme, host and path: enough to tell http from https or a trailing slash. No query string. */
function describe(url: string): string {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return 'an unparseable URL'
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
