import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertAdminAccess } from '@/lib/api-helpers'
import { safeNextPath } from '@/lib/safe-redirect'
import { createGoogleOAuthTransaction, GOOGLE_OAUTH_STATE_TTL_SECONDS } from '@/lib/google/oauth-state'
import {
  authorizeUrl, getMicrosoftCredentials, MICROSOFT_CALLBACK_PATH, MICROSOFT_OAUTH_STATE_COOKIE, MICROSOFT_SCOPES,
  microsoftRedirectUri,
} from '@/lib/microsoft/oauth'

/**
 * Start connecting the fund's Outlook mailbox for sending (admins only). The state and PKCE
 * verifier ride in an encrypted, HttpOnly cookie exactly as the Google flow does (the transaction
 * helpers are provider-neutral); the callback checks them again with the current user.
 */
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse) return access

  const creds = await getMicrosoftCredentials(admin, access.fundId)
  if (!creds) {
    return NextResponse.json({
      error: 'Microsoft not configured. Add the Microsoft app (client) id and secret in Settings > Outbound email.',
    }, { status: 400 })
  }

  const encryptionKey = process.env.ENCRYPTION_KEY
  if (!encryptionKey) {
    return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })
  }
  const returnTo = safeNextPath((req.nextUrl.searchParams.get('return_to') ?? '').slice(0, 200)) ?? '/settings'
  const transaction = createGoogleOAuthTransaction({ encryptionKey, fundId: access.fundId, returnTo, userId: user.id })

  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: microsoftRedirectUri(),
    response_type: 'code',
    response_mode: 'query',
    scope: MICROSOFT_SCOPES.join(' '),
    // The account picker first: a browser signed in to several Microsoft accounts would otherwise
    // connect whichever is current.
    prompt: 'select_account',
    state: transaction.state,
    code_challenge: transaction.codeChallenge,
    code_challenge_method: 'S256',
  })

  const response = NextResponse.redirect(`${authorizeUrl(creds.tenant)}?${params}`)
  response.cookies.set(MICROSOFT_OAUTH_STATE_COOKIE, transaction.cookie, {
    httpOnly: true,
    maxAge: GOOGLE_OAUTH_STATE_TTL_SECONDS,
    path: MICROSOFT_CALLBACK_PATH,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  })
  return response
}
