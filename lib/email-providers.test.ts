// sendOutboundEmail's contract is "throws on failure". Callers (the ops-reminders cron above
// all) record a send as done when it returns, so a provider error that comes back as a value
// instead of a throw marks an unsent email as sent.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const resendSend = vi.fn()
vi.mock('resend', () => ({
  Resend: class { emails = { send: resendSend } },
}))

const postmarkSend = vi.fn()
vi.mock('postmark', () => ({
  ServerClient: class { sendEmail = postmarkSend },
}))

// Gmail: stub credential plumbing; lib/google/gmail's real sendEmail runs against a stubbed fetch.
vi.mock('@/lib/crypto', () => ({ decrypt: (v: string) => v, encrypt: (v: string) => `enc:${v}` }))
vi.mock('@/lib/microsoft/oauth', () => ({
  getMicrosoftCredentials: async () => ({ clientId: 'c', clientSecret: 's', tenant: 'organizations' }),
  refreshMicrosoftToken: async () => ({ accessToken: 'token', refreshToken: 'rotated' }),
}))
vi.mock('@/lib/google/credentials', () => ({ getGoogleCredentials: async () => ({ clientId: 'c', clientSecret: 's' }) }))
vi.mock('@/lib/google/drive', () => ({ getAccessToken: async () => 'token' }))

import { sendOutboundEmail } from './email'

const params = { to: 'gp@example.com', from: 'Fund <ops@example.com>', subject: 'Hi', html: '<p>Hi</p>' }

describe('sendOutboundEmail throws when the provider reports a failure', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    process.env.ENCRYPTION_KEY = 'kek'
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    resendSend.mockReset(); postmarkSend.mockReset()
  })

  it('resend: returns the id on success', async () => {
    resendSend.mockResolvedValue({ data: { id: 're_1' }, error: null })
    await expect(sendOutboundEmail({ provider: 'resend', apiKey: 'k' }, params)).resolves.toEqual({ id: 're_1' })
  })

  it('resend: an { error } result (the SDK does not throw) becomes a throw', async () => {
    resendSend.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'The from address is not verified' } })
    await expect(sendOutboundEmail({ provider: 'resend', apiKey: 'k' }, params)).rejects.toThrow('The from address is not verified')
  })

  it('postmark: a rejected request throws', async () => {
    postmarkSend.mockRejectedValue(new Error('Postmark 422'))
    await expect(sendOutboundEmail({ provider: 'postmark', serverToken: 't' }, params)).rejects.toThrow('Postmark 422')
  })

  it('postmark: a non-zero ErrorCode in a resolved response throws', async () => {
    postmarkSend.mockResolvedValue({ ErrorCode: 406, Message: 'Inactive recipient', MessageID: '' })
    await expect(sendOutboundEmail({ provider: 'postmark', serverToken: 't' }, params)).rejects.toThrow('Inactive recipient')
  })

  it('postmark: returns the MessageID on success', async () => {
    postmarkSend.mockResolvedValue({ ErrorCode: 0, Message: 'OK', MessageID: 'pm_1' })
    await expect(sendOutboundEmail({ provider: 'postmark', serverToken: 't' }, params)).resolves.toEqual({ id: 'pm_1' })
  })


  it('gmail: a non-2xx response throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"invalid_grant"}', { status: 401 })))
    const admin = {
      from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { google_refresh_token_encrypted: 'r', encryption_key_encrypted: 'e' } }) }) }) }),
    } as unknown as SupabaseClient
    await expect(sendOutboundEmail({ provider: 'gmail', admin, fundId: 'f' }, params)).rejects.toThrow(/Failed to send email/)
  })

  describe('outlook', () => {
    const updates: Record<string, unknown>[] = []
    const admin = {
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ({ data: { microsoft_refresh_token_encrypted: 'r', encryption_key_encrypted: 'e', outlook_send_as: null } }) }) }),
        update: (u: Record<string, unknown>) => { updates.push(u); return { eq: async () => ({ error: null }) } },
      }),
    } as unknown as SupabaseClient

    it('sends through Graph sendMail and keeps the rotated refresh token', async () => {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 202 }))
      vi.stubGlobal('fetch', fetchMock)
      await expect(sendOutboundEmail({ provider: 'outlook', admin, fundId: 'f' }, params)).resolves.toEqual({})
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe('https://graph.microsoft.com/v1.0/me/sendMail')
      const body = JSON.parse(String(init?.body))
      expect(body.message.toRecipients).toEqual([{ emailAddress: { address: 'gp@example.com' } }])
      // A typed From is ignored: Outlook sends as the connected mailbox.
      expect(body.message.from).toBeUndefined()
      expect(updates).toContainEqual({ microsoft_refresh_token_encrypted: 'enc:rotated' })
    })

    it('a Graph error throws with a readable message', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"code":"ErrorSendAsDenied","message":"x"}}', { status: 403 })))
      await expect(sendOutboundEmail({ provider: 'outlook', admin, fundId: 'f' }, params)).rejects.toThrow(/Send As rights/)
    })
  })
})
