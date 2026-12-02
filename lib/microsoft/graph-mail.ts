// Sending one email through Microsoft Graph as the fund's connected Outlook mailbox.
//
// Small messages go in one `sendMail` call. Graph caps a request at about 4 MB, and attachments
// travel base64-encoded (a third bigger), so once the attachments pass ATTACH_INLINE_LIMIT the
// message is built as a draft instead: small files attached directly, large ones through an upload
// session, then the draft is sent. Either way the email lands in the sender's Sent Items.

const GRAPH = 'https://graph.microsoft.com/v1.0'

/** Total attachment bytes that still fit a single sendMail request once base64-encoded. */
export const ATTACH_INLINE_LIMIT = 2_500_000
/** Graph's per-file limit for a direct attachment POST; bigger files need an upload session. */
const DIRECT_ATTACHMENT_LIMIT = 3_000_000
/** Upload-session chunks must be a multiple of 320 KiB. */
const UPLOAD_CHUNK = 320 * 1024 * 10

export interface GraphAttachment { filename: string; content: Buffer; contentType: string }

export interface GraphMailParams {
  to: string
  subject: string
  html: string
  cc?: string
  bcc?: string
  /** Send as another mailbox the signed-in user has Send As (or Send on behalf) rights on. */
  from?: string
  attachments?: GraphAttachment[]
}

interface Recipient { emailAddress: { address: string; name?: string } }

/**
 * An address list as typed ("Ada <ada@acme.example>, ops@acme.example"; commas or semicolons) into
 * Graph recipients. Entries without an @ are dropped: lib/email.ts parseAddressList has already
 * refused anything malformed on the paths a person types into.
 */
export function toRecipients(list: string | null | undefined): Recipient[] {
  return (list ?? '')
    .split(/[,;]/)
    .map(e => e.replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .map(entry => {
      const m = entry.match(/^(.*)<([^>]+)>$/)
      const address = (m ? m[2] : entry).trim()
      const name = m ? m[1].trim().replace(/^"|"$/g, '') : ''
      return { emailAddress: name ? { address, name } : { address } }
    })
    .filter(r => r.emailAddress.address.includes('@'))
}

/** The bare address out of "Name <address>", or the input when it has no angle brackets. */
export function bareAddress(value: string): string {
  return (value.match(/<([^>]+)>\s*$/)?.[1] ?? value).trim()
}

/** The Graph message resource for these params, attachments left out. */
export function buildGraphMessage(params: GraphMailParams): Record<string, unknown> {
  const to = toRecipients(params.to)
  if (to.length === 0) throw new Error('No valid recipient address.')
  const message: Record<string, unknown> = {
    subject: params.subject.replace(/[\r\n]+/g, ' '),
    body: { contentType: 'HTML', content: params.html },
    toRecipients: to,
  }
  const cc = toRecipients(params.cc)
  const bcc = toRecipients(params.bcc)
  if (cc.length) message.ccRecipients = cc
  if (bcc.length) message.bccRecipients = bcc
  if (params.from?.trim()) {
    const from = toRecipients(params.from)[0]
    if (from) message.from = from
  }
  return message
}

function fileAttachment(a: GraphAttachment) {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: a.filename,
    contentType: a.contentType,
    contentBytes: a.content.toString('base64'),
  }
}

/** A Graph error body in words: its code and message, with the common ones explained. */
export function graphErrorMessage(status: number, body: string): string {
  let code = ''
  let message = body
  try {
    const parsed = JSON.parse(body) as { error?: { code?: string; message?: string } }
    code = parsed.error?.code ?? ''
    message = parsed.error?.message ?? body
  } catch { /* not JSON */ }
  if (code === 'ErrorSendAsDenied') {
    return 'Outlook refused to send from that address: the connected account has no Send As rights on it. Clear the "send as" address or ask IT to grant the rights.'
  }
  if (code === 'MailboxNotEnabledForRESTAPI' || code === 'ResourceNotFound') {
    return 'The connected Microsoft account has no Exchange Online mailbox to send from.'
  }
  if (status === 401 || code === 'InvalidAuthenticationToken') {
    return 'Outlook rejected the sign-in. An admin needs to reconnect Outlook in Settings.'
  }
  if (status === 403 || code === 'ErrorAccessDenied' || code === 'Authorization_RequestDenied') {
    return 'Outlook denied the send. Your organization may need to approve the app (Mail.Send) for this account.'
  }
  if (status === 429 || code === 'ErrorExceededMessageLimit' || code === 'ApplicationThrottled') {
    return 'Outlook is limiting how fast this mailbox can send. Try again in a few minutes.'
  }
  return `Outlook send failed (${status}${code ? ` ${code}` : ''}): ${message}`.slice(0, 500)
}

async function graph(accessToken: string, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(path.startsWith('https://') ? path : `${GRAPH}${path}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function ok(res: Response): Promise<Response> {
  if (!res.ok) throw new Error(graphErrorMessage(res.status, await res.text()))
  return res
}

/** The connected account's address, to show which mailbox sends. */
export async function graphAccountEmail(accessToken: string): Promise<string | null> {
  const res = await graph(accessToken, 'GET', '/me?$select=mail,userPrincipalName')
  if (!res.ok) return null
  const me = await res.json() as { mail?: string | null; userPrincipalName?: string | null }
  return me.mail || me.userPrincipalName || null
}

async function uploadLargeAttachment(accessToken: string, messageId: string, a: GraphAttachment) {
  const session = await ok(await graph(accessToken, 'POST', `/me/messages/${encodeURIComponent(messageId)}/attachments/createUploadSession`, {
    AttachmentItem: { attachmentType: 'file', name: a.filename, size: a.content.length, contentType: a.contentType },
  }))
  const { uploadUrl } = await session.json() as { uploadUrl: string }
  for (let start = 0; start < a.content.length; start += UPLOAD_CHUNK) {
    const end = Math.min(start + UPLOAD_CHUNK, a.content.length)
    // The upload URL is pre-authorized: sending the bearer token to it is refused.
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': String(end - start),
        'Content-Range': `bytes ${start}-${end - 1}/${a.content.length}`,
      },
      body: new Uint8Array(a.content.subarray(start, end)),
    })
    if (!res.ok) throw new Error(graphErrorMessage(res.status, await res.text()))
  }
}

/** Send one email as the connected mailbox. Throws with a readable message on failure. */
export async function sendGraphMail(accessToken: string, params: GraphMailParams): Promise<{ id?: string }> {
  const message = buildGraphMessage(params)
  const attachments = params.attachments ?? []
  const total = attachments.reduce((n, a) => n + a.content.length, 0)

  if (total <= ATTACH_INLINE_LIMIT) {
    if (attachments.length) message.attachments = attachments.map(fileAttachment)
    // 202 Accepted with no body: Graph gives sendMail no message id.
    await ok(await graph(accessToken, 'POST', '/me/sendMail', { message, saveToSentItems: true }))
    return {}
  }

  const draft = await ok(await graph(accessToken, 'POST', '/me/messages', message))
  const { id } = await draft.json() as { id: string }
  try {
    for (const a of attachments) {
      if (a.content.length <= DIRECT_ATTACHMENT_LIMIT) {
        await ok(await graph(accessToken, 'POST', `/me/messages/${encodeURIComponent(id)}/attachments`, fileAttachment(a)))
      } else {
        await uploadLargeAttachment(accessToken, id, a)
      }
    }
    await ok(await graph(accessToken, 'POST', `/me/messages/${encodeURIComponent(id)}/send`))
  } catch (err) {
    // Leave no half-built draft in the person's Drafts folder.
    await graph(accessToken, 'DELETE', `/me/messages/${encodeURIComponent(id)}`).catch(() => undefined)
    throw err
  }
  return { id }
}
