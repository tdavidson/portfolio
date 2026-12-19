// Microsoft Graph with read access (Mail.Read + offline_access), for mailbox reading: list new
// messages per folder with delta queries, read a message with its attachments, and keep a change
// subscription for push.

import type { NormalizedEmailPayload } from '@/lib/pipeline/normalizePayload'
import { tokenErrorMessage, tokenUrl, type MicrosoftCredentials } from '@/lib/microsoft/oauth'
import type { MessageHeaders } from './types'

export const GRAPH_READ_SCOPES = ['offline_access', 'openid', 'email', 'User.Read', 'Mail.Read']
/**
 * The deal intake mailbox may be a shared mailbox the signed-in admin has access to, which needs
 * Mail.Read.Shared. Kept apart from GRAPH_READ_SCOPES: a refresh may only ask for scopes the sign-in
 * granted, so members' connections keep asking for exactly what they consented to.
 */
export const GRAPH_INTAKE_SCOPES = [...GRAPH_READ_SCOPES, 'Mail.Read.Shared']

export function graphScopesFor(purpose: 'member' | 'intake'): string[] {
  return purpose === 'intake' ? GRAPH_INTAKE_SCOPES : GRAPH_READ_SCOPES
}

/** The Graph path of the mailbox to read: the signed-in one, or a shared mailbox by its address. */
export function graphMailboxPath(sharedAddress?: string | null): string {
  return sharedAddress ? `/users/${encodeURIComponent(sharedAddress)}` : '/me'
}
const API = 'https://graph.microsoft.com/v1.0'
export const GRAPH_FOLDERS = ['inbox', 'sentitems'] as const
/** Graph allows a mail subscription to live a little under three days. */
export const GRAPH_SUBSCRIPTION_MINUTES = 4000

export async function graphTokens(refreshToken: string, creds: MicrosoftCredentials, scopes: string[] = GRAPH_READ_SCOPES): Promise<{ accessToken: string; refreshToken: string | null }> {
  const res = await fetch(tokenUrl(creds.tenant), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: refreshToken,
      grant_type: 'refresh_token', scope: scopes.join(' '),
    }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(tokenErrorMessage(text).replace('Outlook connection', 'mailbox connection'))
  const d = JSON.parse(text) as { access_token?: string; refresh_token?: string }
  if (!d.access_token) throw new Error('Microsoft returned no access token.')
  return { accessToken: d.access_token, refreshToken: d.refresh_token ?? null }
}

async function call(token: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, {
    ...init, headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  if (res.status === 404) return null
  if (res.status === 204) return {}
  if (!res.ok) throw new Error(`Microsoft Graph ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

export async function graphMe(token: string): Promise<{ email: string }> {
  const me = await call(token, '/me?$select=mail,userPrincipalName')
  return { email: String(me?.mail ?? me?.userPrincipalName ?? '').toLowerCase() }
}

const addr = (r: any) => r?.emailAddress?.address ? `${r.emailAddress.name ?? ''} <${r.emailAddress.address}>` : ''

/**
 * New messages in a folder since its delta link, or, with none, received on or after `since`.
 * Returns their headers and the folder's next delta link.
 */
export async function graphDelta(token: string, folder: string, opts: { deltaLink?: string | null; since: string; max?: number; mailbox?: string }): Promise<{ headers: MessageHeaders[]; deltaLink: string | null }> {
  const select = '$select=internetMessageId,from,toRecipients,ccRecipients,subject,receivedDateTime'
  let url: string | null = opts.deltaLink
    ?? `${API}${opts.mailbox ?? '/me'}/mailFolders/${folder}/messages/delta?${select}&$filter=receivedDateTime+ge+${encodeURIComponent(`${opts.since}T00:00:00Z`)}`
  const headers: MessageHeaders[] = []
  let deltaLink: string | null = null
  while (url && headers.length < (opts.max ?? 1000)) {
    const page: any = await call(token, url, { headers: { Prefer: 'odata.maxpagesize=100' } })
    if (!page) return { headers, deltaLink: null }
    for (const m of page.value ?? []) {
      if (m['@removed']) continue
      headers.push({
        id: m.id, from: addr(m.from), to: (m.toRecipients ?? []).map(addr).join(', '), cc: (m.ccRecipients ?? []).map(addr).join(', '),
        subject: m.subject ?? null, messageId: m.internetMessageId ?? null, date: m.receivedDateTime ?? null,
      })
    }
    deltaLink = page['@odata.deltaLink'] ?? deltaLink
    url = page['@odata.nextLink'] ?? null
  }
  return { headers, deltaLink: url ? null : deltaLink }
}

/** Whether the signed-in account can read the mailbox's inbox (a shared mailbox it was given access to). */
export async function graphCanRead(token: string, mailbox: string): Promise<boolean> {
  try {
    return !!(await call(token, `${mailbox}/mailFolders/inbox?$select=id`))
  } catch {
    return false
  }
}

export async function graphMessage(token: string, id: string, to: string, mailbox = '/me'): Promise<NormalizedEmailPayload | null> {
  const m = await call(token, `${mailbox}/messages/${id}?$select=subject,body,from,internetMessageId,receivedDateTime,hasAttachments`)
  if (!m) return null
  const attachments: NormalizedEmailPayload['attachments'] = []
  if (m.hasAttachments) {
    const list = await call(token, `${mailbox}/messages/${id}/attachments`)
    for (const a of list?.value ?? []) {
      if (a['@odata.type'] !== '#microsoft.graph.fileAttachment' || !a.contentBytes) continue
      const buf = Buffer.from(a.contentBytes, 'base64')
      attachments.push({ filename: a.name ?? 'attachment', contentType: a.contentType ?? 'application/octet-stream', content: a.contentBytes, size: buf.length })
    }
  }
  const isHtml = m.body?.contentType === 'html'
  return {
    from: String(m.from?.emailAddress?.address ?? '').toLowerCase(), fromName: m.from?.emailAddress?.name ?? undefined, to,
    date: m.receivedDateTime ?? undefined, subject: m.subject ?? '',
    textBody: isHtml ? '' : String(m.body?.content ?? ''), htmlBody: isHtml ? String(m.body?.content ?? '') : '',
    messageId: m.internetMessageId ?? undefined, attachments,
  }
}

export async function graphSubscribe(token: string, notificationUrl: string, clientState: string, mailbox = '/me'): Promise<{ id: string; expiresAt: string }> {
  const expiresAt = new Date(Date.now() + GRAPH_SUBSCRIPTION_MINUTES * 60_000).toISOString()
  const s = await call(token, '/subscriptions', {
    method: 'POST',
    body: JSON.stringify({ changeType: 'created', notificationUrl, resource: `${mailbox.slice(1)}/mailFolders('inbox')/messages`, expirationDateTime: expiresAt, clientState }),
  })
  return { id: s.id, expiresAt: s.expirationDateTime ?? expiresAt }
}

export async function graphRenew(token: string, id: string): Promise<string | null> {
  const expiresAt = new Date(Date.now() + GRAPH_SUBSCRIPTION_MINUTES * 60_000).toISOString()
  const s = await call(token, `/subscriptions/${id}`, { method: 'PATCH', body: JSON.stringify({ expirationDateTime: expiresAt }) })
  return s ? (s.expirationDateTime ?? expiresAt) : null
}

export async function graphUnsubscribe(token: string, id: string): Promise<void> {
  await call(token, `/subscriptions/${id}`, { method: 'DELETE' }).catch(() => undefined)
}
