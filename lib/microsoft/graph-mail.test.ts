import { describe, it, expect, vi, afterEach } from 'vitest'
import { ATTACH_INLINE_LIMIT, bareAddress, buildGraphMessage, graphErrorMessage, sendGraphMail, toRecipients } from './graph-mail'

afterEach(() => vi.unstubAllGlobals())

describe('toRecipients', () => {
  it('reads bare and named addresses, commas or semicolons', () => {
    expect(toRecipients('Jane Doe <jane@acme.example>; ops@acme.example,')).toEqual([
      { emailAddress: { address: 'jane@acme.example', name: 'Jane Doe' } },
      { emailAddress: { address: 'ops@acme.example' } },
    ])
  })
  it('drops entries that are not addresses, and empty input', () => {
    expect(toRecipients('not an address')).toEqual([])
    expect(toRecipients(undefined)).toEqual([])
  })
  it('bareAddress takes the address out of a display name', () => {
    expect(bareAddress('Acme Ventures <gp@fund.example>')).toBe('gp@fund.example')
    expect(bareAddress('gp@fund.example')).toBe('gp@fund.example')
  })
})

describe('buildGraphMessage', () => {
  it('builds an HTML message with copies and a send-as mailbox', () => {
    const m = buildGraphMessage({ to: 'a@acme.example', cc: 'b@acme.example', bcc: 'c@acme.example', from: 'reports@fund.example', subject: 'Q3\r\nrequest', html: '<p>Hi</p>' })
    expect(m).toEqual({
      subject: 'Q3 request',
      body: { contentType: 'HTML', content: '<p>Hi</p>' },
      toRecipients: [{ emailAddress: { address: 'a@acme.example' } }],
      ccRecipients: [{ emailAddress: { address: 'b@acme.example' } }],
      bccRecipients: [{ emailAddress: { address: 'c@acme.example' } }],
      from: { emailAddress: { address: 'reports@fund.example' } },
    })
  })
  it('refuses a message with no valid recipient', () => {
    expect(() => buildGraphMessage({ to: '', subject: 's', html: 'h' })).toThrow(/No valid recipient/)
  })
})

describe('sendGraphMail', () => {
  it('sends small attachments inline in one sendMail call', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }))
    vi.stubGlobal('fetch', fetchMock)
    await sendGraphMail('tok', { to: 'a@acme.example', subject: 's', html: 'h', attachments: [{ filename: 'n.pdf', content: Buffer.from('pdf'), contentType: 'application/pdf' }] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toMatch(/\/me\/sendMail$/)
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    const body = JSON.parse(String(init.body))
    expect(body.saveToSentItems).toBe(true)
    expect(body.message.attachments[0]).toMatchObject({ name: 'n.pdf', contentBytes: Buffer.from('pdf').toString('base64') })
  })

  it('builds a draft for large attachments, uploads, then sends it', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url.replace('https://graph.microsoft.com/v1.0', '')}`)
      if (url.endsWith('/me/messages')) return new Response(JSON.stringify({ id: 'm1' }), { status: 201 })
      if (url.endsWith('/createUploadSession')) return new Response(JSON.stringify({ uploadUrl: 'https://upload.example/s' }), { status: 200 })
      return new Response(null, { status: url.includes('upload.example') ? 200 : 202 })
    }))
    const big = Buffer.alloc(ATTACH_INLINE_LIMIT + 1_000_000)
    await sendGraphMail('tok', { to: 'a@acme.example', subject: 's', html: 'h', attachments: [{ filename: 'big.pdf', content: big, contentType: 'application/pdf' }] })
    expect(calls[0]).toBe('POST /me/messages')
    expect(calls[1]).toBe('POST /me/messages/m1/attachments/createUploadSession')
    expect(calls.filter(c => c.startsWith('PUT https://upload.example')).length).toBeGreaterThan(0)
    expect(calls[calls.length - 1]).toBe('POST /me/messages/m1/send')
  })

  it('deletes the draft when a step fails', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`)
      if (url.endsWith('/me/messages')) return new Response(JSON.stringify({ id: 'm1' }), { status: 201 })
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return new Response('{"error":{"code":"ErrorAccessDenied","message":"no"}}', { status: 403 })
    }))
    const big = Buffer.alloc(ATTACH_INLINE_LIMIT + 10)
    await expect(sendGraphMail('tok', { to: 'a@acme.example', subject: 's', html: 'h', attachments: [{ filename: 'b.pdf', content: big, contentType: 'application/pdf' }] }))
      .rejects.toThrow(/denied/)
    expect(calls.some(c => c.startsWith('DELETE'))).toBe(true)
  })
})

describe('graphErrorMessage', () => {
  it('explains the common errors', () => {
    expect(graphErrorMessage(401, '{}')).toMatch(/reconnect Outlook/)
    expect(graphErrorMessage(429, '{}')).toMatch(/limiting/)
    expect(graphErrorMessage(400, '{"error":{"code":"Weird","message":"Odd"}}')).toBe('Outlook send failed (400 Weird): Odd')
  })
})
