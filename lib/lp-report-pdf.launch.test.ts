// The Chromium launch every PDF goes through: one unpack per instance, and a retry when the binary
// is still being written (ETXTBSY), which used to fail a render outright.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const launch = vi.fn()
vi.mock('puppeteer-core', () => ({ default: { launch: (...a: unknown[]) => launch(...a) } }))
vi.mock('fs', async orig => ({ ...(await orig<typeof import('fs')>()), existsSync: () => true }))

const busy = () => Object.assign(new Error('spawn ETXTBSY'), { code: 'ETXTBSY' })

describe('launchBrowser', () => {
  beforeEach(() => { launch.mockReset() })

  it('retries a busy binary and then launches', async () => {
    const { launchBrowser } = await import('./lp-report-pdf')
    const browser = { close: vi.fn() }
    launch.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy()).mockResolvedValueOnce(browser)
    await expect(launchBrowser(undefined, { waitMs: 1 })).resolves.toBe(browser)
    expect(launch).toHaveBeenCalledTimes(3)
  })

  it('gives up after its attempts, and never retries another failure', async () => {
    const { launchBrowser } = await import('./lp-report-pdf')
    launch.mockRejectedValue(busy())
    await expect(launchBrowser(undefined, { attempts: 2, waitMs: 1 })).rejects.toThrow(/ETXTBSY/)
    expect(launch).toHaveBeenCalledTimes(2)
    launch.mockReset().mockRejectedValue(new Error('Failed to launch the browser process'))
    await expect(launchBrowser(undefined, { waitMs: 1 })).rejects.toThrow(/Failed to launch/)
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('resolves the executable once for renders that start together', async () => {
    const { getChromeConfig } = await import('./lp-report-pdf')
    const [a, b] = [getChromeConfig(), getChromeConfig()]
    expect(a).toBe(b)
  })
})
