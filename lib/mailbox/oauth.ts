// Sign-in for mailbox reading: a member connects their own mailbox with read access. Separate from
// the fund's sending connection (Settings > Outbound email), which an admin makes once for the fund
// with send-only access: these flows have their own callback paths and cookies, so the two never mix.
//
// Each callback path must be added to the OAuth client as an authorized redirect URI:
//   Google:    <app>/api/mailbox/connect/google/callback
//   Microsoft: <app>/api/mailbox/connect/microsoft/callback

import { NextRequest, NextResponse } from 'next/server'
import { appBaseUrl } from '@/lib/microsoft/oauth'
import { safeNextPath } from '@/lib/safe-redirect'
import { requestOrigin } from '@/lib/site-links'
import type { MailboxProvider } from './types'

export const MAILBOX_RETURN = '/settings#mailbox'

/**
 * The fund's deal intake mailbox signs in through the same callbacks (no extra redirect URIs to
 * register). Which flow a callback finishes is carried in the encrypted state's return path, with
 * the Microsoft 365 shared mailbox to read, when one was named.
 */
export function intakeReturn(sharedMailbox?: string | null): string {
  const q = new URLSearchParams({ intake: '1' })
  if (sharedMailbox) q.set('shared', sharedMailbox)
  return `/settings?${q}#deal-intake`
}

/** The intake flow's details, from a state's return path; null for a member's own mailbox. */
export function parseIntakeReturn(returnTo: string): { sharedMailbox: string | null } | null {
  const url = new URL(returnTo, 'https://app.invalid')
  if (url.searchParams.get('intake') !== '1') return null
  const shared = url.searchParams.get('shared')
  return { sharedMailbox: shared && isMailboxAddress(shared) ? shared.trim().toLowerCase() : null }
}

export function isMailboxAddress(value: string): boolean {
  return /^[^\s@<>(),;:"]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value.trim())
}

export function mailboxCallbackPath(provider: MailboxProvider): string {
  return provider === 'gmail' ? '/api/mailbox/connect/google/callback' : '/api/mailbox/connect/microsoft/callback'
}

export function mailboxCookie(provider: MailboxProvider): string {
  return provider === 'gmail' ? 'mailbox_google_oauth_state' : 'mailbox_microsoft_oauth_state'
}

export function mailboxRedirectUri(provider: MailboxProvider): string {
  return `${appBaseUrl()}${mailboxCallbackPath(provider)}`
}

export function setStateCookie(res: NextResponse, provider: MailboxProvider, value: string, maxAge: number) {
  res.cookies.set(mailboxCookie(provider), value, {
    httpOnly: true, maxAge, path: mailboxCallbackPath(provider), sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
  })
}

/**
 * Back to Settings with `mailbox=connected` or `mailbox_error=<code>` (the intake flow: `intake=…`
 * or `intake_error=…`), clearing the state cookie.
 */
export function finish(req: NextRequest, provider: MailboxProvider, outcome: { error?: string; intake?: boolean }) {
  const key = outcome.intake ? 'intake' : 'mailbox'
  const q = outcome.error ? `${key}_error=${encodeURIComponent(outcome.error)}` : `${key}=connected`
  const target = safeNextPath(`/settings?${q}#${outcome.intake ? 'deal-intake' : 'mailbox'}`) ?? '/settings'
  const res = NextResponse.redirect(new URL(target, requestOrigin(req)))
  setStateCookie(res, provider, '', 0)
  return res
}
