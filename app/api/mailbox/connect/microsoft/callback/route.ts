import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { consumeGoogleOAuthTransaction } from '@/lib/google/oauth-state'
import { getMicrosoftCredentials, tokenUrl } from '@/lib/microsoft/oauth'
import { logActivity } from '@/lib/activity'
import { mailboxReadingEnabled, saveConnection } from '@/lib/mailbox/connections'
import { graphCanRead, graphMailboxPath, graphMe, graphScopesFor } from '@/lib/mailbox/graph'
import { finish as finishFlow, mailboxCookie, mailboxRedirectUri, parseIntakeReturn } from '@/lib/mailbox/oauth'
import { stopIntakePush } from '@/lib/mailbox/service'

/** Microsoft's answer when a tenant lets only its admins approve apps. */
const needsAdminConsent = (text: string | null) => /consent_required|AADSTS65001|AADSTS90094|admin approval|admin consent/i.test(text ?? '')

/**
 * Finishes both Microsoft mailbox sign-ins: a member's own mailbox, and the fund's deal intake
 * mailbox (admins; told apart by the return path sealed in the state, see lib/mailbox/oauth.ts),
 * which may be a shared mailbox the admin has access to.
 */
export async function GET(req: NextRequest) {
  let intake: { sharedMailbox: string | null } | null = null
  const finish = (r: NextRequest, p: 'outlook', o: { error?: string }) => finishFlow(r, p, { ...o, intake: !!intake })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return finish(req, 'outlook', { error: 'signed_out' })

  const encryptionKey = process.env.ENCRYPTION_KEY
  const state = req.nextUrl.searchParams.get('state')
  if (!encryptionKey || !state) return finish(req, 'outlook', { error: 'invalid_state' })
  const tx = consumeGoogleOAuthTransaction({ cookie: req.cookies.get(mailboxCookie('outlook'))?.value, encryptionKey, state, userId: user.id })
  if (!tx) return finish(req, 'outlook', { error: 'invalid_state' })
  intake = parseIntakeReturn(tx.returnTo)
  const error = req.nextUrl.searchParams.get('error')
  if (error) {
    const description = `${error} ${req.nextUrl.searchParams.get('error_description') ?? ''}`
    return finish(req, 'outlook', { error: needsAdminConsent(description) ? 'admin_consent_required' : 'consent_denied' })
  }
  const code = req.nextUrl.searchParams.get('code')
  if (!code) return finish(req, 'outlook', { error: 'missing_params' })

  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse || access.fundId !== tx.fundId) return finish(req, 'outlook', { error: 'forbidden' })
  if (intake && access.role !== 'admin') return finish(req, 'outlook', { error: 'forbidden' })
  if (!intake && !(await mailboxReadingEnabled(admin, tx.fundId))) return finish(req, 'outlook', { error: 'turned_off' })
  const scopes = graphScopesFor(intake ? 'intake' : 'member')
  const creds = await getMicrosoftCredentials(admin, tx.fundId)
  if (!creds) return finish(req, 'outlook', { error: 'not_configured' })

  const tokenRes = await fetch(tokenUrl(creds.tenant), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId, client_secret: creds.clientSecret, code, code_verifier: tx.codeVerifier,
      grant_type: 'authorization_code', redirect_uri: mailboxRedirectUri('outlook'), scope: scopes.join(' '),
    }),
  })
  if (!tokenRes.ok) {
    const body = await tokenRes.text()
    console.error('[mailbox-microsoft] Token exchange failed:', body.slice(0, 300))
    return finish(req, 'outlook', { error: needsAdminConsent(body) ? 'admin_consent_required' : 'token_exchange_failed' })
  }
  const tokens = await tokenRes.json() as { access_token?: string; refresh_token?: string }
  if (!tokens.refresh_token || !tokens.access_token) return finish(req, 'outlook', { error: 'no_refresh_token' })

  try {
    const me = await graphMe(tokens.access_token)
    const shared = intake?.sharedMailbox && intake.sharedMailbox !== me.email ? intake.sharedMailbox : null
    if (shared && !(await graphCanRead(tokens.access_token, graphMailboxPath(shared)))) {
      return finish(req, 'outlook', { error: 'shared_mailbox_denied' })
    }
    if (intake) await stopIntakePush(admin, tx.fundId)
    await saveConnection(admin, {
      fundId: tx.fundId, userId: user.id, provider: 'outlook', email: me.email, refreshToken: tokens.refresh_token, backfillFrom: null,
      purpose: intake ? 'intake' : 'member', mailboxAddress: shared,
    })
  } catch (err) {
    console.error('[mailbox-microsoft] Could not save:', err)
    return finish(req, 'outlook', { error: 'save_failed' })
  }
  logActivity(admin, tx.fundId, user.id, intake ? 'settings.mailbox_intake_connect' : 'settings.mailbox_connect', { provider: 'outlook' })
  return finish(req, 'outlook', {})
}
