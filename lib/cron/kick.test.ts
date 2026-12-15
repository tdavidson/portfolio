import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { kickCron, normalizeBaseUrl } from './kick'

// A kick that never reaches its worker used to fail silently, leaving queued work for the daily
// tick. These pin that every outcome leaves a [kick] line, and that the secret never appears in one.

const SECRET = 'test-secret-value'

describe('kickCron', () => {
  let log: ReturnType<typeof vi.spyOn>
  let error: ReturnType<typeof vi.spyOn>
  let warn: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', SECRET)
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://app.fund.example')
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    error = vi.spyOn(console, 'error').mockImplementation(() => {})
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const allLines = () => [...log.mock.calls, ...error.mock.calls, ...warn.mock.calls].map(c => String(c[0]))

  it('calls the worker with the secret and does not follow redirects', async () => {
    const fetchMock = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    vi.stubGlobal('fetch', fetchMock)
    await kickCron('memo-agent-worker')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://app.fund.example/api/cron/memo-agent-worker')
    expect(init.headers.authorization).toBe(`Bearer ${SECRET}`)
    expect(init.redirect).toBe('manual')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[kick] memo-agent-worker: started on app.fund.example'))
  })

  it('logs a refused kick as an error, with the redirect target host', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {
      status: 307,
      headers: { location: 'https://login.example/sso?next=/api/cron/memo-agent-worker' },
    })))
    await kickCron('memo-agent-worker')
    expect(error).toHaveBeenCalledWith('[kick] memo-agent-worker: 307 from app.fund.example (redirects to https://login.example/sso)')
  })

  it('logs a 401 as an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })))
    await kickCron('company-updates-ocr')
    expect(error).toHaveBeenCalledWith('[kick] company-updates-ocr: 401 from app.fund.example')
  })

  it('logs an unreachable host as an error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new TypeError('fetch failed'), { name: 'TypeError' })))
    await kickCron('memo-agent-worker')
    expect(error).toHaveBeenCalledWith('[kick] memo-agent-worker: failed to reach app.fund.example: TypeError fetch failed')
  })

  it('warns when it cannot send at all', async () => {
    vi.stubEnv('CRON_SECRET', '')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await kickCron('memo-agent-worker')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith('[kick] memo-agent-worker: not sent (CRON_SECRET not set)')
  })

  it('never logs the secret', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 401 })))
    await kickCron('memo-agent-worker')
    expect(allLines().join('\n')).not.toContain(SECRET)
  })

  it('sends to https when the site URL says http', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'http://app.fund.example/')
    const fetchMock = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    vi.stubGlobal('fetch', fetchMock)
    await kickCron('memo-agent-worker')
    expect(fetchMock.mock.calls[0][0]).toBe('https://app.fund.example/api/cron/memo-agent-worker')
  })

  it('follows one redirect on the same host, keeping the secret', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 308, headers: { location: 'https://app.fund.example/api/cron/memo-agent-worker2' } }))
      .mockRejectedValueOnce(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))
    vi.stubGlobal('fetch', fetchMock)
    await kickCron('memo-agent-worker')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe('https://app.fund.example/api/cron/memo-agent-worker2')
    expect(fetchMock.mock.calls[1][1].headers.authorization).toBe(`Bearer ${SECRET}`)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('started on app.fund.example'))
  })

  it('does not resend the secret to another host or over http', async () => {
    for (const location of ['https://login.example/sso', 'http://app.fund.example/api/cron/memo-agent-worker']) {
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 308, headers: { location } }))
      vi.stubGlobal('fetch', fetchMock)
      await kickCron('memo-agent-worker')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })
})

describe('normalizeBaseUrl', () => {
  it('uses https, keeps local http, and drops trailing slashes', () => {
    expect(normalizeBaseUrl('http://app.fund.example/')).toBe('https://app.fund.example')
    expect(normalizeBaseUrl('app.fund.example')).toBe('https://app.fund.example')
    expect(normalizeBaseUrl('https://app.fund.example/base//')).toBe('https://app.fund.example/base')
    expect(normalizeBaseUrl('http://localhost:3000')).toBe('http://localhost:3000')
  })
})
