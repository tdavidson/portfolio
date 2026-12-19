import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { consumeGoogleOAuthTransaction } from '@/lib/google/oauth-state'
import { logActivity } from '@/lib/activity'
import { mailboxReadingEnabled, saveConnection } from '@/lib/mailbox/connections'
import { gmailProfile } from '@/lib/mailbox/gmail'
import { finish as finishFlow, mailboxCookie, mailboxRedirectUri, parseIntakeReturn } from '@/lib/mailbox/oauth'
import { stopIntakePush } from '@/lib/mailbox/service'

/**
 * Finishes both Google mailbox sign-ins: a member's own mailbox, and the fund's deal intake mailbox
 * (admins; told apart by the return path sealed in the state, see lib/mailbox/oauth.ts).
 */
export async function GET(req: NextRequest) {
  let intake: { sharedMailbox: string | null } | null = null
  const finish = (r: NextRequest, p: 'gmail', o: { error?: string }) => finishFlow(r, p, { ...o, intake: !!intake })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return finish(req, 'gmail', { error: 'signed_out' })

  const encryptionKey = process.env.ENCRYPTION_KEY
  const state = req.nextUrl.searchParams.get('state')
  if (!encryptionKey || !state) return finish(req, 'gmail', { error: 'invalid_state' })
  const tx = consumeGoogleOAuthTransaction({ cookie: req.cookies.get(mailboxCookie('gmail'))?.value, encryptionKey, state, userId: user.id })
  if (!tx) return finish(req, 'gmail', { error: 'invalid_state' })
  intake = parseIntakeReturn(tx.returnTo)
  if (req.nextUrl.searchParams.get('error')) return finish(req, 'gmail', { error: 'consent_denied' })
  const code = req.nextUrl.searchParams.get('code')
  if (!code) return finish(req, 'gmail', { error: 'missing_params' })

  // Membership, the role and the fund switch are checked again now, not trusted from the start of the
  // flow. The intake mailbox is the fund's own, for admins, and does not wait on the members' switch.
  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse || access.fundId !== tx.fundId) return finish(req, 'gmail', { error: 'forbidden' })
  if (intake && access.role !== 'admin') return finish(req, 'gmail', { error: 'forbidden' })
  if (!intake && !(await mailboxReadingEnabled(admin, tx.fundId))) return finish(req, 'gmail', { error: 'turned_off' })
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
    if (intake) await stopIntakePush(admin, tx.fundId)
    await saveConnection(admin, {
      fundId: tx.fundId, userId: user.id, provider: 'gmail', email: profile.email, refreshToken: tokens.refresh_token, backfillFrom: null,
      purpose: intake ? 'intake' : 'member',
    })
  } catch (err) {
    console.error('[mailbox-google] Could not save:', err)
    return finish(req, 'gmail', { error: 'save_failed' })
  }
  logActivity(admin, tx.fundId, user.id, intake ? 'settings.mailbox_intake_connect' : 'settings.mailbox_connect', { provider: 'gmail' })
  return finish(req, 'gmail', {})
}
