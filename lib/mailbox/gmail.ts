// Gmail with read access (gmail.readonly), for mailbox reading. Plain REST calls, no SDK: list new
// message ids (from the mailbox history, or a search for a backfill), read a message's headers, read
// a whole message with its attachments, and watch/stop push to a Pub/Sub topic.

import type { NormalizedEmailPayload } from '@/lib/pipeline/normalizePayload'
import type { MessageHeaders } from './types'

export const GMAIL_READ_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly']
const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

export async function gmailAccessToken(refreshToken: string, creds: { clientId: string; clientSecret: string }): Promise<string> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }),
  })
  const text = await res.text()
  if (!res.ok) {
    if (/invalid_grant/.test(text)) throw new Error('The Gmail connection has expired or was revoked. Reconnect it in Settings. (A personal Gmail account on an OAuth client in testing expires every seven days.)')
    throw new Error(`Google sign-in failed: ${text.slice(0, 200)}`)
  }
  const data = JSON.parse(text) as { access_token?: string }
  if (!data.access_token) throw new Error('Google returned no access token.')
  return data.access_token
}

async function get(token: string, path: string): Promise<any> {
  const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Gmail ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

export async function gmailProfile(token: string): Promise<{ email: string; historyId: string }> {
  const p = await get(token, '/profile')
  return { email: String(p?.emailAddress ?? '').toLowerCase(), historyId: String(p?.historyId ?? '') }
}

/** Message ids added since `historyId`, and the new history id. null when the history has expired. */
export async function gmailHistory(token: string, historyId: string, max = 500): Promise<{ ids: string[]; historyId: string } | null> {
  const ids = new Set<string>()
  let pageToken: string | undefined
  let latest = historyId
  do {
    const qs = new URLSearchParams({ startHistoryId: historyId, historyTypes: 'messageAdded', maxResults: '500' })
    if (pageToken) qs.set('pageToken', pageToken)
    const page = await get(token, `/history?${qs}`)
    if (!page) return null
    for (const h of page.history ?? []) for (const m of h.messagesAdded ?? []) if (m.message?.id) ids.add(m.message.id)
    if (page.historyId) latest = String(page.historyId)
    pageToken = page.nextPageToken
  } while (pageToken && ids.size < max)
  return { ids: Array.from(ids), historyId: latest }
}

/** Message ids from a search (a backfill: `after:2026/01/01`), newest first, up to `max`. */
export async function gmailSearch(token: string, q: string, max = 500, pageToken?: string): Promise<{ ids: string[]; next?: string }> {
  const ids: string[] = []
  let token2 = pageToken
  do {
    const qs = new URLSearchParams({ q, maxResults: '500' })
    if (token2) qs.set('pageToken', token2)
    const page = await get(token, `/messages?${qs}`)
    for (const m of page?.messages ?? []) ids.push(m.id)
    token2 = page?.nextPageToken
  } while (token2 && ids.length < max)
  return { ids, next: token2 }
}

const header = (hs: { name: string; value: string }[] | undefined, name: string) =>
  hs?.find(h => h.name.toLowerCase() === name.toLowerCase())?.value ?? null

export async function gmailHeaders(token: string, id: string): Promise<MessageHeaders | null> {
  const qs = new URLSearchParams({ format: 'metadata' })
  for (const h of ['From', 'To', 'Cc', 'Subject', 'Message-ID', 'Date']) qs.append('metadataHeaders', h)
  const m = await get(token, `/messages/${id}?${qs}`)
  if (!m) return null
  const hs = m.payload?.headers
  return {
    id, from: header(hs, 'From'), to: header(hs, 'To'), cc: header(hs, 'Cc'), subject: header(hs, 'Subject'),
    messageId: header(hs, 'Message-ID'), date: header(hs, 'Date'), labels: m.labelIds ?? [],
  }
}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

/** A whole message as the pipeline's normalised payload, attachments included. */
export async function gmailMessage(token: string, id: string, to: string): Promise<NormalizedEmailPayload | null> {
  const m = await get(token, `/messages/${id}?format=full`)
  if (!m) return null
  let text = '', html = ''
  const attachments: NormalizedEmailPayload['attachments'] = []
  const walk = async (part: any) => {
    if (!part) return
    const mime = String(part.mimeType ?? '')
    if (part.filename && (part.body?.attachmentId || part.body?.data)) {
      const data = part.body.data
        ? b64url(part.body.data)
        : b64url(String((await get(token, `/messages/${id}/attachments/${part.body.attachmentId}`))?.data ?? ''))
      attachments.push({ filename: part.filename, contentType: mime || 'application/octet-stream', content: data.toString('base64'), size: data.length })
    } else if (mime === 'text/plain' && part.body?.data && !text) {
      text = b64url(part.body.data).toString('utf8')
    } else if (mime === 'text/html' && part.body?.data && !html) {
      html = b64url(part.body.data).toString('utf8')
    }
    for (const p of part.parts ?? []) await walk(p)
  }
  await walk(m.payload)
  const hs = m.payload?.headers
  const from = header(hs, 'From') ?? ''
  const addr = from.match(/<([^>]+)>/)?.[1] ?? from
  const name = from.includes('<') ? from.slice(0, from.indexOf('<')).trim().replace(/^"|"$/g, '') : undefined
  return {
    from: addr.trim().toLowerCase(), fromName: name || undefined, to,
    date: header(hs, 'Date') ?? undefined, subject: header(hs, 'Subject') ?? '',
    textBody: text, htmlBody: html, messageId: header(hs, 'Message-ID') ?? undefined, attachments,
  }
}

export async function gmailWatch(token: string, topicName: string): Promise<{ historyId: string; expiration: string }> {
  const res = await fetch(`${API}/watch`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ topicName, labelIds: ['INBOX', 'SENT'], labelFilterBehavior: 'include' }),
  })
  if (!res.ok) throw new Error(`Gmail watch failed: ${(await res.text()).slice(0, 200)}`)
  const d = await res.json() as { historyId: string; expiration: string }
  return { historyId: String(d.historyId), expiration: new Date(Number(d.expiration)).toISOString() }
}

export async function gmailStop(token: string): Promise<void> {
  await fetch(`${API}/stop`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }).catch(() => undefined)
}

export async function revokeGoogleToken(refreshToken: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' }).catch(() => undefined)
}
