// Read new portfolio mail from connected mailboxes. Headers come first; a message is downloaded
// only when keepReason (filter.ts) says it is mail with a portfolio company. The fund's deal intake
// mailbox (purpose 'intake') is the exception: every message received in it is taken, as mail sent
// to the inbound address is, and its Sent folder is never read. Runs from the daily
// worker, from push notifications, and on demand ("Check now" in Settings, the MCP tool).
//
// Every run has a deadline. A cursor moves only past messages that were looked at, so a run that
// stops early leaves the rest to the next one, and the Message-ID claim (ingest.ts) keeps a message
// that is looked at twice from being taken twice.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { getMicrosoftCredentials } from '@/lib/microsoft/oauth'
import { buildIndex, keepReason, takeForIntake, type PortfolioMailIndex } from './filter'
import { gmailAccessToken, gmailHeaders, gmailHistory, gmailMessage, gmailProfile, gmailSearch } from './gmail'
import { GRAPH_FOLDERS, graphDelta, graphMailboxPath, graphMessage, graphScopesFor, graphTokens } from './graph'
import { alreadyTaken, ingestMessage, messageKey } from './ingest'
import { mailboxReadingEnabled, storeRotatedToken, updateConnection } from './connections'
import { ensurePush } from './push'
import type { MailboxConnection, MessageHeaders } from './types'

export interface SyncResult {
  mailbox: string
  provider: MailboxConnection['provider']
  looked: number
  taken: number
  done: boolean
  error?: string
}

const SKIP_GMAIL_LABELS = ['SPAM', 'TRASH', 'DRAFT', 'CHAT']
/** Messages looked at per page of a backfill. */
const PAGE = 100

/** The fund's portfolio mail index: company contacts, company domains, authorized senders. */
export async function loadIndex(admin: SupabaseClient, fundId: string): Promise<PortfolioMailIndex> {
  const db = admin as any
  const [companies, contacts, senders, mailboxes] = await Promise.all([
    db.from('companies').select('contact_email').eq('fund_id', fundId).eq('holding_type', 'company'),
    // From the company contacts table where it exists (older installs have only companies.contact_email).
    db.from('company_contacts').select('email').eq('fund_id', fundId).then((r: any) => r, () => ({ data: null })),
    db.from('authorized_senders').select('email').eq('fund_id', fundId),
    db.from('mailbox_connections').select('email').eq('fund_id', fundId),
  ])
  // Company websites, where the column exists.
  const sites = await db.from('companies').select('website').eq('fund_id', fundId).eq('holding_type', 'company').not('website', 'is', null)
    .then((r: any) => r, () => ({ data: null }))
  const contactEmails: string[] = []
  for (const c of companies.data ?? []) for (const e of c.contact_email ?? []) if (e) contactEmails.push(e)
  for (const c of contacts.data ?? []) if (c.email) contactEmails.push(c.email)
  return buildIndex({
    contactEmails,
    websites: (sites.error ? [] : sites.data ?? []).map((s: any) => s.website).filter(Boolean),
    authorizedSenders: (senders.data ?? []).map((s: any) => s.email).filter(Boolean),
    memberEmails: (mailboxes.data ?? []).map((m: any) => m.email).filter(Boolean),
  })
}

interface Ctx {
  admin: SupabaseClient
  conn: MailboxConnection
  index: PortfolioMailIndex
  deadline: number
  result: SyncResult
}

const outOfTime = (ctx: Ctx) => Date.now() > ctx.deadline

/** Look at one message's headers and take it when it is portfolio mail. */
async function consider(ctx: Ctx, h: MessageHeaders, read: () => Promise<import('@/lib/pipeline/normalizePayload').NormalizedEmailPayload | null>, sent: boolean) {
  ctx.result.looked++
  if (ctx.conn.purpose === 'intake' ? !takeForIntake(h, ctx.conn, sent) : !keepReason(h, ctx.index)) return
  if (await alreadyTaken(ctx.admin, ctx.conn.fundId, messageKey(ctx.conn, h.messageId, h.id))) return
  const payload = await read()
  if (!payload) return
  const outcome = await ingestMessage(ctx.admin, ctx.conn, payload, { providerMessageId: h.id, sent })
  if (outcome === 'taken') ctx.result.taken++
}

async function gmailIds(ctx: Ctx, token: string, ids: string[]): Promise<boolean> {
  for (const id of ids) {
    if (outOfTime(ctx)) return false
    const h = await gmailHeaders(token, id)
    if (!h || (h.labels ?? []).some(l => SKIP_GMAIL_LABELS.includes(l))) continue
    await consider(ctx, h, () => gmailMessage(token, id, ctx.conn.email), (h.labels ?? []).includes('SENT'))
  }
  return true
}

const gmailDate = (iso: string) => iso.slice(0, 10).replace(/-/g, '/')

async function syncGmail(ctx: Ctx): Promise<void> {
  const { admin, conn } = ctx
  const creds = await getGoogleCredentials(admin, conn.fundId)
  if (!creds) throw new Error('Google sign-in is not set up for this fund. An admin adds the Google client id and secret in Settings.')
  const token = await gmailAccessToken(conn.refreshToken, creds)
  const cursor: Record<string, string> = { ...(conn.cursor ?? {}) }

  // New mail since the last run.
  if (!cursor.historyId) {
    cursor.historyId = (await gmailProfile(token)).historyId
  } else {
    const history = await gmailHistory(token, cursor.historyId)
    if (history) {
      if (await gmailIds(ctx, token, history.ids)) cursor.historyId = history.historyId
      else ctx.result.done = false
    } else {
      // The history has expired (about a week): search from the last run instead.
      const since = gmailDate(conn.lastSyncedAt ?? new Date(Date.now() - 7 * 86_400_000).toISOString())
      const found = await gmailSearch(token, `after:${since} -in:chats -in:spam -in:trash`, 1000)
      if (await gmailIds(ctx, token, found.ids)) cursor.historyId = (await gmailProfile(token)).historyId
      else ctx.result.done = false
    }
  }

  // Older mail, a page at a time, when the member asked for a backfill.
  if (conn.backfillFrom && !conn.backfillDoneAt) {
    let page: string | undefined = cursor.backfillPage || undefined
    let finished = false
    while (!outOfTime(ctx)) {
      const found = await gmailSearch(token, `after:${gmailDate(conn.backfillFrom)} -in:chats -in:spam -in:trash`, PAGE, page)
      if (!(await gmailIds(ctx, token, found.ids))) break
      page = found.next
      cursor.backfillPage = page ?? ''
      await updateConnection(admin, conn.id, { cursor })
      if (!page) { finished = true; break }
    }
    if (finished) {
      delete cursor.backfillPage
      await updateConnection(admin, conn.id, { backfill_done_at: new Date().toISOString() })
    } else ctx.result.done = false
  }
  await updateConnection(admin, conn.id, { cursor })
  await ensurePush(admin, conn, token).catch(() => undefined)
}

async function syncOutlook(ctx: Ctx): Promise<void> {
  const { admin, conn } = ctx
  const creds = await getMicrosoftCredentials(admin, conn.fundId)
  if (!creds) throw new Error('Microsoft sign-in is not set up for this fund. An admin adds the Microsoft app in Settings.')
  const { accessToken, refreshToken } = await graphTokens(conn.refreshToken, creds, graphScopesFor(conn.purpose))
  if (refreshToken) await storeRotatedToken(admin, conn, refreshToken)
  const cursor: Record<string, string> = { ...(conn.cursor ?? {}) }
  // A first run reads from the backfill date (or today); later runs follow each folder's delta link.
  const since = (conn.backfillFrom ?? new Date().toISOString()).slice(0, 10)

  const mailbox = graphMailboxPath(conn.mailboxAddress)
  const read = conn.mailboxAddress || conn.email
  // The intake mailbox reads its inbox only.
  const folders = conn.purpose === 'intake' ? GRAPH_FOLDERS.filter(f => f === 'inbox') : GRAPH_FOLDERS
  for (const folder of folders) {
    if (outOfTime(ctx)) { ctx.result.done = false; break }
    const { headers, deltaLink } = await graphDelta(accessToken, folder, { deltaLink: cursor[folder] || null, since, mailbox })
    let complete = true
    for (const h of headers) {
      if (outOfTime(ctx)) { complete = false; break }
      await consider(ctx, h, () => graphMessage(accessToken, h.id, read, mailbox), folder === 'sentitems')
    }
    if (complete && deltaLink) cursor[folder] = deltaLink
    else ctx.result.done = false
  }
  await updateConnection(admin, conn.id, { cursor })
  if (ctx.result.done && conn.backfillFrom && !conn.backfillDoneAt) {
    await updateConnection(admin, conn.id, { backfill_done_at: new Date().toISOString() })
  }
  await ensurePush(admin, conn, accessToken).catch(() => undefined)
}

/**
 * Read one connection until it is caught up or the deadline passes. Never throws: a failure is
 * recorded on the connection (status error, with the reason the member sees in Settings).
 */
export async function syncConnection(
  admin: SupabaseClient,
  conn: MailboxConnection,
  opts: { deadline: number; index?: PortfolioMailIndex },
): Promise<SyncResult> {
  const result: SyncResult = { mailbox: conn.email, provider: conn.provider, looked: 0, taken: 0, done: true }
  try {
    // The fund switch governs members' own mailboxes. The intake mailbox is the fund's own, connected
    // by an admin in Settings > Deal intake mailbox, and is read whenever it is connected.
    if (conn.purpose !== 'intake' && !(await mailboxReadingEnabled(admin, conn.fundId))) {
      return { ...result, error: 'Mailbox reading is turned off for this fund.' }
    }
    const index = opts.index ?? await loadIndex(admin, conn.fundId)
    const ctx: Ctx = { admin, conn, index, deadline: opts.deadline, result }
    if (conn.provider === 'gmail') await syncGmail(ctx)
    else await syncOutlook(ctx)
    await updateConnection(admin, conn.id, {
      status: 'active', last_error: null, last_synced_at: new Date().toISOString(),
      messages_taken: conn.messagesTaken + result.taken,
    })
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err)
    result.done = false
    await updateConnection(admin, conn.id, {
      status: 'error', last_error: result.error.slice(0, 500), messages_taken: conn.messagesTaken + result.taken,
    })
  }
  return result
}

/** Read several connections in turn, sharing each fund's index, within one deadline. */
export async function syncConnections(admin: SupabaseClient, conns: MailboxConnection[], deadline: number): Promise<SyncResult[]> {
  const indexes = new Map<string, PortfolioMailIndex>()
  const results: SyncResult[] = []
  for (const conn of conns) {
    if (Date.now() > deadline) break
    if (!indexes.has(conn.fundId)) indexes.set(conn.fundId, await loadIndex(admin, conn.fundId))
    results.push(await syncConnection(admin, conn, { deadline, index: indexes.get(conn.fundId) }))
  }
  return results
}
