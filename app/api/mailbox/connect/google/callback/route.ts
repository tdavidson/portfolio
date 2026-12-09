import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { consumeGoogleOAuthTransaction } from '@/lib/google/oauth-state'
import { logActivity } from '@/lib/activity'
import { mailboxReadingEnabled, saveConnection } from '@/lib/mailbox/connections'
import { gmailProfile } from '@/lib/mailbox/gmail'
import { finish, mailboxCookie, mailboxRedirectUri } from '@/lib/mailbox/oauth'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return finish(req, 'gmail', { error: 'signed_out' })

  const encryptionKey = process.env.ENCRYPTION_KEY
  const state = req.nextUrl.searchParams.get('state')
  if (!encryptionKey || !state) return finish(req, 'gmail', { error: 'invalid_state' })
  const tx = consumeGoogleOAuthTransaction({ cookie: req.cookies.get(mailboxCookie('gmail'))?.value, encryptionKey, state, userId: user.id })
  if (!tx) return finish(req, 'gmail', { error: 'invalid_state' })
  if (req.nextUrl.searchParams.get('error')) return finish(req, 'gmail', { error: 'consent_denied' })
  const code = req.nextUrl.searchParams.get('code')
  if (!code) return finish(req, 'gmail', { error: 'missing_params' })

  // Membership and the fund switch are checked again now, not trusted from the start of the flow.
  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse || access.fundId !== tx.fundId) return finish(req, 'gmail', { error: 'forbidden' })
  if (!(await mailboxReadingEnabled(admin, tx.fundId))) return finish(req, 'gmail', { error: 'turned_off' })
  const creds = await getGoogleCredentials(admin, tx.fundId)
  if (!creds) return finish(req, 'gmail', { error: 'not_configured' })

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId, client_secret: creds.clientSecret, code, code_verifier: tx.codeVerifier,
      grant_type: 'authorization_code', redirect_uri: mailboxRedirectUri('gmail'),
    }),
  })
  if (!tokenRes.ok) {
    console.error('[mailbox-google] Token exchange failed:', (await tokenRes.text()).slice(0, 300))
    return finish(req, 'gmail', { error: 'token_exchange_failed' })
  }
  const tokens = await tokenRes.json() as { access_token?: string; refresh_token?: string; scope?: string }
  if (!tokens.refresh_token || !tokens.access_token) return finish(req, 'gmail', { error: 'no_refresh_token' })
  if (!(tokens.scope ?? '').includes('gmail.readonly')) return finish(req, 'gmail', { error: 'scope_missing' })

  try {
    const profile = await gmailProfile(tokens.access_token)
    await saveConnection(admin, { fundId: tx.fundId, userId: user.id, provider: 'gmail', email: profile.email, refreshToken: tokens.refresh_token, backfillFrom: null })
  } catch (err) {
    console.error('[mailbox-google] Could not save:', err)
    return finish(req, 'gmail', { error: 'save_failed' })
  }
  logActivity(admin, tx.fundId, user.id, 'settings.mailbox_connect', { provider: 'gmail' })
  return finish(req, 'gmail', {})
}
