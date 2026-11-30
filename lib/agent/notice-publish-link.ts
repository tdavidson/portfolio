// Publishing a capital call's notices from a function that does not ship Chromium.
//
// Each notice is a rendered PDF, so publishing runs only where headless Chromium ships
// (lib/pdf-routes.mjs). The chat's functions (/api/mcp, /api/agent) do not, so they ask
// app/api/agent/call-notices/publish to do it, with a signed token naming the fund, the member and
// exactly what to publish:
//
//   * `staged` — an approved publish_call_notices (lib/pending-actions/call-notices.ts): the call,
//     the partners and the previewToken the person was shown. The route runs the same executor the
//     app's Approvals page does, which refuses a stale token and any blocker.
//   * `proposed_call` — the notices of a call just issued by approving a proposed call
//     (lp_proposed_call_approve), as the app's Approve button publishes them. The route checks the
//     proposal is approved and issued that call.
//   * `staged_receipts` — an approved send_call_receipts (lib/pending-actions/call-receipts.ts).
//   * `staged_statements` — an approved publish_lp_statements (lib/pending-actions/lp-statements.ts).
//
// The token is a bearer for that one publish for a few minutes, and the route trusts it only to say
// who asked for what: it re-checks, live, that the member is still an admin of the fund with the
// access the publish needs. It travels in the Authorization header, never in a URL. The key is
// derived from ENCRYPTION_KEY with its own purpose label, so it is neither a report link's key nor
// the one that wraps stored credentials, and a report link is never accepted here (or vice versa).

import { createHmac, hkdfSync, timingSafeEqual } from 'crypto'
import { currentChangeSource, type ChangeSource } from '@/lib/audit/source'
import { responseError, selfOrigin, selfRequestHeaders, type FetchLike } from './self-request'

export const NOTICE_PUBLISH_PATH = '/api/agent/call-notices/publish'

/** Five minutes: the route verifies it on arrival, so this only has to cover the hop. */
export const NOTICE_PUBLISH_TTL_SECONDS = 5 * 60

interface Base {
  fundId: string
  userId: string
  /** The vehicle (portfolio_group), as resolved for the caller. */
  vehicle: string
  callId: string
  /** Which door the change came through, for the audit trail (lib/audit/source.ts). */
  source?: ChangeSource
}

/** An approved publish_distribution_notices: `callId` carries the distribution's id. */
export interface DistributionNoticeEmailClaim { delivery: 'link' | 'attachment' | 'both'; subject?: string | null; message?: string | null }

/** An approved publish_lp_statements: no call, a period instead. */
export interface StatementPublishClaim {
  preset: string | null
  start: string | null
  end: string | null
  basis: string | null
  force: boolean
}

export type NoticePublishClaims =
  | (Base & { mode: 'staged'; lpEntityIds: string[] | null; previewToken: string; email?: DistributionNoticeEmailClaim | null; exp: number })
  | (Base & { mode: 'staged_receipts'; lineIds: string[] | null; previewToken: string; email: DistributionNoticeEmailClaim | null; exp: number })
  | (Omit<Base, 'callId'> & { callId?: undefined; mode: 'staged_statements'; lpEntityIds: string[] | null; previewToken: string; statement: StatementPublishClaim; exp: number })
  | (Base & { mode: 'proposed_call'; proposedCallId: string; exp: number })
  | (Base & { mode: 'staged_distribution'; lpEntityIds: string[] | null; previewToken: string; email: DistributionNoticeEmailClaim | null; exp: number })
  // A test of the notice email: one partner's DRAFT notice emailed to the member only. Publishes nothing.
  | (Base & { mode: 'test_email'; noticeKind: 'capital_call' | 'distribution'; lpEntityIds: string[] | null; email: DistributionNoticeEmailClaim; exp: number })

export type NoticePublishRequest =
  | Omit<Extract<NoticePublishClaims, { mode: 'staged' }>, 'exp'>
  | Omit<Extract<NoticePublishClaims, { mode: 'proposed_call' }>, 'exp'>
  | Omit<Extract<NoticePublishClaims, { mode: 'staged_distribution' }>, 'exp'>
  | Omit<Extract<NoticePublishClaims, { mode: 'test_email' }>, 'exp'>
  | Omit<Extract<NoticePublishClaims, { mode: 'staged_receipts' }>, 'exp'>
  | Omit<Extract<NoticePublishClaims, { mode: 'staged_statements' }>, 'exp'>

/** What the route returns: as executePublishCallNotices does. */
export interface NoticePublishResult {
  callId: string
  published: number
  reused: number
  errors: string[]
}

function key(): Buffer {
  const secret = process.env.ENCRYPTION_KEY
  if (!secret) throw new Error('ENCRYPTION_KEY environment variable is not set')
  return Buffer.from(hkdfSync('sha256', secret, 'portfolio', 'agent-notice-publish-v1', 32))
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const mac = (body: string) => createHmac('sha256', key()).update(body).digest()

export function signNoticePublish(req: NoticePublishRequest, now = Date.now()): string {
  const exp = Math.floor(now / 1000) + NOTICE_PUBLISH_TTL_SECONDS
  const body = b64(JSON.stringify({ ...req, exp }))
  return `${body}.${b64(mac(body))}`
}

const str = (v: unknown) => typeof v === 'string' && v.length > 0
const ids = (v: unknown) => v === null || (Array.isArray(v) && v.every(str))
const emailOk = (e: any) => !!e && ['link', 'attachment', 'both'].includes(e.delivery)
const optStr = (v: unknown) => v === null || typeof v === 'string'

/** The claims, or null for anything forged, malformed, expired or not naming a whole publish. */
export function verifyNoticePublish(token: string, now = Date.now()): NoticePublishClaims | null {
  const [body, sig, extra] = String(token ?? '').split('.')
  if (!body || !sig || extra !== undefined) return null
  const given = Buffer.from(sig, 'base64url')
  const expected = mac(body)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let c: any
  try { c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch { return null }
  if (!c || typeof c.exp !== 'number' || c.exp * 1000 <= now) return null
  if (!str(c.fundId) || !str(c.userId) || !str(c.vehicle)) return null
  if (c.mode === 'staged_statements') {
    const st = c.statement
    if (!str(c.previewToken) || !ids(c.lpEntityIds) || !st || typeof st !== 'object') return null
    if (!optStr(st.preset) || !optStr(st.start) || !optStr(st.end) || !optStr(st.basis) || typeof st.force !== 'boolean') return null
    return c
  }
  if (!str(c.callId)) return null
  if (c.mode === 'staged') {
    if (!str(c.previewToken)) return null
    if (c.lpEntityIds !== null && !(Array.isArray(c.lpEntityIds) && c.lpEntityIds.every(str))) return null
    if (c.email !== undefined && c.email !== null && !emailOk(c.email)) return null
    return c
  }
  if (c.mode === 'staged_receipts') {
    if (!str(c.previewToken) || !ids(c.lineIds)) return null
    if (c.email !== null && !emailOk(c.email)) return null
    return c
  }
  if (c.mode === 'proposed_call') return str(c.proposedCallId) ? c : null
  if (c.mode === 'staged_distribution') {
    if (!str(c.previewToken)) return null
    if (c.lpEntityIds !== null && !(Array.isArray(c.lpEntityIds) && c.lpEntityIds.every(str))) return null
    if (c.email !== null && !(c.email && ['link', 'attachment', 'both'].includes(c.email.delivery))) return null
    return c
  }
  if (c.mode === 'test_email') {
    if (c.noticeKind !== 'capital_call' && c.noticeKind !== 'distribution') return null
    if (c.lpEntityIds !== null && !(Array.isArray(c.lpEntityIds) && c.lpEntityIds.every(str))) return null
    if (!(c.email && ['link', 'attachment', 'both'].includes(c.email.delivery))) return null
    return c
  }
  return null
}

/** The token from `Authorization: Bearer <token>`. */
export function bearerToken(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? '')
  return m ? m[1] : null
}

/**
 * Ask the Chromium-bundled route to publish, and wait for it. Throws with the route's own words on
 * any refusal or failure, so the caller can say exactly what did not happen.
 */
export async function publishNoticesRemotely(
  req: NoticePublishRequest, opts: { origin?: string; fetch?: FetchLike } = {},
): Promise<NoticePublishResult> {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init))
  const token = signNoticePublish({ ...req, source: req.source ?? currentChangeSource() })
  let res: Response
  try {
    res = await doFetch(`${selfOrigin(opts.origin)}${NOTICE_PUBLISH_PATH}`, {
      method: 'POST',
      headers: selfRequestHeaders({ authorization: `Bearer ${token}`, 'content-type': 'application/json' }),
      body: '{}',
      cache: 'no-store',
    })
  } catch (e) {
    throw new Error(`Could not reach the notice publisher: ${(e as Error)?.message ?? 'network error'}.`)
  }
  if (!res.ok) throw new Error(`The notices were not published (${await responseError(res)}).`)
  const body = await res.json().catch(() => null) as { result?: NoticePublishResult } | null
  if (!body?.result || typeof body.result.published !== 'number') {
    throw new Error('The notice publisher answered without a result. Check the call\'s notices in the app before retrying.')
  }
  return body.result
}

/**
 * Ask the Chromium-bundled route to run a staged receipt send or statement publish, and wait for
 * it. Throws with the route's own words on any refusal or failure.
 */
export async function runStagedRemotely(
  req: Extract<NoticePublishRequest, { mode: 'staged_receipts' | 'staged_statements' }>,
  opts: { origin?: string; fetch?: FetchLike } = {},
): Promise<Record<string, unknown>> {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init))
  const token = signNoticePublish({ ...req, source: req.source ?? currentChangeSource() })
  const what = req.mode === 'staged_receipts' ? 'receipts were not sent' : 'statements were not published'
  let res: Response
  try {
    res = await doFetch(`${selfOrigin(opts.origin)}${NOTICE_PUBLISH_PATH}`, {
      method: 'POST',
      headers: selfRequestHeaders({ authorization: `Bearer ${token}`, 'content-type': 'application/json' }),
      body: '{}',
      cache: 'no-store',
    })
  } catch (e) {
    throw new Error(`Could not reach the document publisher: ${(e as Error)?.message ?? 'network error'}.`)
  }
  if (!res.ok) throw new Error(`The ${what} (${await responseError(res)}).`)
  const body = await res.json().catch(() => null) as { result?: Record<string, unknown> } | null
  if (!body?.result) throw new Error('The document publisher answered without a result. Check the LP documents in the app before retrying.')
  return body.result
}

function emailClaimOf(e: any): DistributionNoticeEmailClaim | null {
  return e && typeof e === 'object'
    ? { delivery: (['link', 'attachment', 'both'].includes(e.delivery) ? e.delivery : 'attachment') as DistributionNoticeEmailClaim['delivery'], subject: typeof e.subject === 'string' ? e.subject : null, message: typeof e.message === 'string' ? e.message : null }
    : null
}

const idList = (v: unknown) => (Array.isArray(v) ? v.map(String) : null)

/** The executor a chat's approve_action supplies for a staged send_call_receipts. */
export function remoteSendCallReceiptsExecutor(opts: { origin?: string; fetch?: FetchLike } = {}) {
  return async (deps: { fundId: string; userId: string; origin?: string }, input: any): Promise<Record<string, unknown>> => {
    const vehicle = typeof input?.vehicle === 'string' ? input.vehicle : ''
    const callId = String(input?.callId ?? '')
    const previewToken = String(input?.previewToken ?? '')
    if (!vehicle || !callId || !previewToken) throw new Error('This request names no vehicle, call or preview token. Reject it and stage it again.')
    return runStagedRemotely(
      { mode: 'staged_receipts', fundId: deps.fundId, userId: deps.userId, vehicle, callId, lineIds: idList(input?.lineIds), previewToken, email: emailClaimOf(input?.email) },
      { origin: opts.origin ?? deps.origin, fetch: opts.fetch },
    )
  }
}

/** The executor a chat's approve_action supplies for a staged publish_lp_statements. */
export function remotePublishLpStatementsExecutor(opts: { origin?: string; fetch?: FetchLike } = {}) {
  return async (deps: { fundId: string; userId: string; origin?: string }, input: any): Promise<Record<string, unknown>> => {
    const vehicle = typeof input?.vehicle === 'string' ? input.vehicle : ''
    const previewToken = String(input?.previewToken ?? '')
    if (!vehicle || !previewToken) throw new Error('This request names no vehicle or preview token. Reject it and stage it again.')
    const s = (v: unknown) => (typeof v === 'string' && v ? v : null)
    return runStagedRemotely(
      {
        mode: 'staged_statements', fundId: deps.fundId, userId: deps.userId, vehicle, lpEntityIds: idList(input?.lpEntityIds), previewToken,
        statement: { preset: s(input?.preset), start: s(input?.start), end: s(input?.end), basis: s(input?.basis), force: input?.force === true },
      },
      { origin: opts.origin ?? deps.origin, fetch: opts.fetch },
    )
  }
}

/** What a notice test returns: where it went and whose notice it was. */
export interface NoticeTestResult { ok: true; test: true; sentTo: string; sampleOf: string | null }

/**
 * Ask the Chromium-bundled route to email one partner's DRAFT notice to the member as a test, and
 * wait for it. Nothing is published. Throws with the route's own words on any refusal.
 */
export async function testNoticeEmailRemotely(
  req: Omit<Extract<NoticePublishClaims, { mode: 'test_email' }>, 'exp'>, opts: { origin?: string; fetch?: FetchLike } = {},
): Promise<NoticeTestResult> {
  const doFetch: FetchLike = opts.fetch ?? ((input, init) => fetch(input, init))
  const token = signNoticePublish({ ...req, source: req.source ?? currentChangeSource() })
  let res: Response
  try {
    res = await doFetch(`${selfOrigin(opts.origin)}${NOTICE_PUBLISH_PATH}`, {
      method: 'POST',
      headers: selfRequestHeaders({ authorization: `Bearer ${token}`, 'content-type': 'application/json' }),
      body: '{}',
      cache: 'no-store',
    })
  } catch (e) {
    throw new Error(`Could not reach the notice service: ${(e as Error)?.message ?? 'network error'}.`)
  }
  if (!res.ok) throw new Error(`The test was not sent (${await responseError(res)}).`)
  const body = await res.json().catch(() => null) as { result?: NoticeTestResult } | null
  if (!body?.result?.sentTo) throw new Error('The notice service answered without a result.')
  return body.result
}

/**
 * The executor a chat's approve_action supplies for a staged publish_call_notices
 * (lib/pending-actions/service.ts, `personConfirms`): the same publish the app's Approvals page runs,
 * run by the Chromium-bundled route as the approving admin. The vehicle is the one pinned when it
 * was staged; the route resolves it again through the approver's access.
 */
export function remotePublishCallNoticesExecutor(opts: { origin?: string; fetch?: FetchLike } = {}) {
  return async (deps: { fundId: string; userId: string; origin?: string }, input: any): Promise<Record<string, unknown>> => {
    const vehicle = typeof input?.vehicle === 'string' ? input.vehicle : ''
    const callId = String(input?.callId ?? '')
    const previewToken = String(input?.previewToken ?? '')
    if (!vehicle || !callId || !previewToken) throw new Error('This request names no vehicle, call or preview token. Reject it and stage it again.')
    const lpEntityIds = Array.isArray(input?.lpEntityIds) ? input.lpEntityIds.map(String) : null
    const result = await publishNoticesRemotely(
      { mode: 'staged', fundId: deps.fundId, userId: deps.userId, vehicle, callId, lpEntityIds, previewToken, email: emailClaimOf(input?.email) },
      { origin: opts.origin ?? deps.origin, fetch: opts.fetch },
    )
    return { ...result }
  }
}

/**
 * The executor a chat's approve_action supplies for a staged publish_distribution_notices: the
 * Approvals page's executor, run by the Chromium-bundled route as the approving admin.
 */
export function remotePublishDistributionNoticesExecutor(opts: { origin?: string; fetch?: FetchLike } = {}) {
  return async (deps: { fundId: string; userId: string; origin?: string }, input: any): Promise<Record<string, unknown>> => {
    const vehicle = typeof input?.vehicle === 'string' ? input.vehicle : ''
    const distributionId = String(input?.distributionId ?? '')
    const previewToken = String(input?.previewToken ?? '')
    if (!vehicle || !distributionId || !previewToken) throw new Error('This request names no vehicle, distribution or preview token. Reject it and stage it again.')
    const lpEntityIds = Array.isArray(input?.lpEntityIds) ? input.lpEntityIds.map(String) : null
    const email = emailClaimOf(input?.email)
    const result = await publishNoticesRemotely(
      { mode: 'staged_distribution', fundId: deps.fundId, userId: deps.userId, vehicle, callId: distributionId, lpEntityIds, previewToken, email },
      { origin: opts.origin ?? deps.origin, fetch: opts.fetch },
    )
    return { ...result }
  }
}
