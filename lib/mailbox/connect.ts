// The start of a mailbox sign-in, shared by a member connecting their own mailbox
// (/api/mailbox/connect/*) and an admin connecting the fund's deal intake mailbox
// (/api/mailbox/intake/connect/*). Both finish at the same callbacks (oauth.ts), which tell the two
// apart by the return path sealed in the state.

import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { createGoogleOAuthTransaction, GOOGLE_OAUTH_STATE_TTL_SECONDS } from '@/lib/google/oauth-state'
import { authorizeUrl, getMicrosoftCredentials } from '@/lib/microsoft/oauth'
import { GMAIL_READ_SCOPES } from './gmail'
import { GRAPH_INTAKE_SCOPES, GRAPH_READ_SCOPES } from './graph'
import { intakeReturn, MAILBOX_RETURN, mailboxRedirectUri, setStateCookie } from './oauth'
import type { MailboxProvider } from './types'

export async function startMailboxSignIn(
  admin: SupabaseClient,
  input: { fundId: string; userId: string; provider: MailboxProvider; intake?: { sharedMailbox: string | null } },
): Promise<NextResponse> {
  const encryptionKey = process.env.ENCRYPTION_KEY
  if (!encryptionKey) return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })
  const returnTo = input.intake ? intakeReturn(input.intake.sharedMailbox) : MAILBOX_RETURN

  if (input.provider === 'gmail') {
    const creds = await getGoogleCredentials(admin, input.fundId)
    if (!creds) return NextResponse.json({ error: 'Google sign-in is not set up. An admin adds the Google client id and secret in Settings.' }, { status: 400 })
    const tx = createGoogleOAuthTransaction({ encryptionKey, fundId: input.fundId, returnTo, userId: input.userId })
    const params = new URLSearchParams({
      client_id: creds.clientId,
      redirect_uri: mailboxRedirectUri('gmail'),
      response_type: 'code',
      scope: GMAIL_READ_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'false',
      state: tx.state,
      code_challenge: tx.codeChallenge,
      code_challenge_method: 'S256',
    })
    const res = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
    setStateCookie(res, 'gmail', tx.cookie, GOOGLE_OAUTH_STATE_TTL_SECONDS)
    return res
  }

  const creds = await getMicrosoftCredentials(admin, input.fundId)
  if (!creds) return NextResponse.json({ error: 'Microsoft sign-in is not set up. An admin adds the Microsoft app in Settings > Outbound email.' }, { status: 400 })
  const tx = createGoogleOAuthTransaction({ encryptionKey, fundId: input.fundId, returnTo, userId: input.userId })
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: mailboxRedirectUri('outlook'),
    response_type: 'code',
    response_mode: 'query',
    scope: (input.intake ? GRAPH_INTAKE_SCOPES : GRAPH_READ_SCOPES).join(' '),
    prompt: 'select_account',
    state: tx.state,
    code_challenge: tx.codeChallenge,
    code_challenge_method: 'S256',
  })
  const res = NextResponse.redirect(`${authorizeUrl(creds.tenant)}?${params}`)
  setStateCookie(res, 'outlook', tx.cookie, GOOGLE_OAUTH_STATE_TTL_SECONDS)
  return res
}
