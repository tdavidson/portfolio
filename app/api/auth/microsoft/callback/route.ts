import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { decrypt, encrypt } from '@/lib/crypto'
import { assertAdminAccess } from '@/lib/api-helpers'
import { safeNextPath } from '@/lib/safe-redirect'
import { requestOrigin } from '@/lib/site-links'
import { logActivity } from '@/lib/activity'
import { consumeGoogleOAuthTransaction } from '@/lib/google/oauth-state'
import {
  getMicrosoftCredentials, MICROSOFT_CALLBACK_PATH, MICROSOFT_OAUTH_STATE_COOKIE, MICROSOFT_SCOPES, microsoftRedirectUri,
  tokenUrl,
} from '@/lib/microsoft/oauth'
import { graphAccountEmail } from '@/lib/microsoft/graph-mail'

function redirectAndClearState(req: NextRequest, target: string) {
  const response = NextResponse.redirect(new URL(safeNextPath(target) ?? '/settings', requestOrigin(req)))
  response.cookies.set(MICROSOFT_OAUTH_STATE_COOKIE, '', {
    httpOnly: true,
    maxAge: 0,
    path: MICROSOFT_CALLBACK_PATH,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  })
  return response
}

function withError(returnTo: string, code: string): string {
  return `${returnTo}${returnTo.includes('?') ? '&' : '?'}outlook_error=${code}`
}

/** Microsoft's error for "this tenant lets only admins approve apps". */
function needsAdminConsent(error: string | null, description: string | null): boolean {
  return error === 'consent_required' || /AADSTS65001|AADSTS90094|admin approval|admin consent/i.test(description ?? '')
}

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.redirect(new URL('/auth', requestOrigin(req)))

  const code = req.nextUrl.searchParams.get('code')
  const stateParam = req.nextUrl.searchParams.get('state')
  const error = req.nextUrl.searchParams.get('error')
  const errorDescription = req.nextUrl.searchParams.get('error_description')

  if (!stateParam) return redirectAndClearState(req, '/settings?outlook_error=missing_params')
  const encryptionKey = process.env.ENCRYPTION_KEY
  if (!encryptionKey) return redirectAndClearState(req, '/settings?outlook_error=server_error')
  const transaction = consumeGoogleOAuthTransaction({
    cookie: req.cookies.get(MICROSOFT_OAUTH_STATE_COOKIE)?.value,
    encryptionKey,
    state: stateParam,
    userId: user.id,
  })
  if (!transaction) return redirectAndClearState(req, '/settings?outlook_error=invalid_state')
  const { codeVerifier, fundId, returnTo } = transaction
  if (error) {
    return redirectAndClearState(req, withError(returnTo, needsAdminConsent(error, errorDescription) ? 'admin_consent_required' : 'consent_denied'))
  }
  if (!code) return redirectAndClearState(req, withError(returnTo, 'missing_params'))

  // Re-check admin membership now: starting the flow never grants a right to finish it after demotion.
  const admin = createAdminClient()
  const access = await assertAdminAccess(admin, user.id)
  if (access instanceof NextResponse || access.fundId !== fundId) {
    return redirectAndClearState(req, '/settings?outlook_error=forbidden')
  }

  const creds = await getMicrosoftCredentials(admin, fundId)
  if (!creds) return redirectAndClearState(req, withError(returnTo, 'not_configured'))

  const tokenRes = await fetch(tokenUrl(creds.tenant), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: microsoftRedirectUri(),
      code_verifier: codeVerifier,
      scope: MICROSOFT_SCOPES.join(' '),
    }),
  })
  if (!tokenRes.ok) {
    const body = await tokenRes.text()
    console.error('[microsoft-oauth] Token exchange failed:', body.slice(0, 500))
    return redirectAndClearState(req, withError(returnTo, needsAdminConsent(null, body) ? 'admin_consent_required' : 'token_exchange_failed'))
  }
  const tokens = await tokenRes.json() as { access_token?: string; refresh_token?: string }
  if (!tokens.refresh_token) return redirectAndClearState(req, withError(returnTo, 'no_refresh_token'))

  const account = tokens.access_token ? await graphAccountEmail(tokens.access_token) : null

  const { data: settings } = await (admin as any)
    .from('fund_settings')
    .select('encryption_key_encrypted')
    .eq('fund_id', fundId)
    .single()
  if (!settings?.encryption_key_encrypted) return redirectAndClearState(req, withError(returnTo, 'no_encryption_key'))

  const dek = decrypt(settings.encryption_key_encrypted, encryptionKey)
  const { error: updateError } = await (admin as any)
    .from('fund_settings')
    .update({
      microsoft_refresh_token_encrypted: encrypt(tokens.refresh_token, dek),
      microsoft_account_email: account,
    })
    .eq('fund_id', fundId)
  if (updateError) return redirectAndClearState(req, withError(returnTo, 'save_failed'))

  logActivity(admin, fundId, user.id, 'settings.outlook_connect', {})
  const separator = returnTo.includes('?') ? '&' : '?'
  return redirectAndClearState(req, `${returnTo}${separator}outlook_connected=true`)
}
