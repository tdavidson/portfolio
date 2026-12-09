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

/** Back to Settings with `mailbox=connected` or `mailbox_error=<code>`, clearing the state cookie. */
export function finish(req: NextRequest, provider: MailboxProvider, outcome: { error?: string }) {
  const q = outcome.error ? `mailbox_error=${encodeURIComponent(outcome.error)}` : `mailbox=connected`
  const target = safeNextPath(`/settings?${q}#mailbox`) ?? '/settings'
  const res = NextResponse.redirect(new URL(target, requestOrigin(req)))
  setStateCookie(res, provider, '', 0)
  return res
}
