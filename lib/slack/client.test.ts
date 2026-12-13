import { describe, expect, it } from 'vitest'
import { slackSignature, verifySlackSignature } from './client'

const SECRET = '8f742231b10e8888abcd99yyyzzz85a5'
const BODY = 'payload=%7B%22type%22%3A%22block_actions%22%7D'

describe('Slack request signatures', () => {
  it('accepts a fresh, correctly signed request', () => {
    const ts = '1700000000'
    const sig = slackSignature(SECRET, ts, BODY)
    expect(sig).toMatch(/^v0=[0-9a-f]{64}$/)
    expect(verifySlackSignature(SECRET, { timestamp: ts, signature: sig }, BODY, 1700000100)).toBe(true)
  })

  it('refuses a wrong secret, a changed body, an old request or missing headers', () => {
    const ts = '1700000000'
    const sig = slackSignature(SECRET, ts, BODY)
    expect(verifySlackSignature('other-secret', { timestamp: ts, signature: sig }, BODY, 1700000000)).toBe(false)
    expect(verifySlackSignature(SECRET, { timestamp: ts, signature: sig }, `${BODY}x`, 1700000000)).toBe(false)
    expect(verifySlackSignature(SECRET, { timestamp: ts, signature: sig }, BODY, 1700000000 + 301)).toBe(false)
    expect(verifySlackSignature(SECRET, { timestamp: null, signature: sig }, BODY, 1700000000)).toBe(false)
    expect(verifySlackSignature(SECRET, { timestamp: ts, signature: null }, BODY, 1700000000)).toBe(false)
    expect(verifySlackSignature(SECRET, { timestamp: 'abc', signature: sig }, BODY, 1700000000)).toBe(false)
  })
})
