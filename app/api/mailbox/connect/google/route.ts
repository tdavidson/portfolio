import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { createGoogleOAuthTransaction, GOOGLE_OAUTH_STATE_TTL_SECONDS } from '@/lib/google/oauth-state'
import { mailboxReadingEnabled } from '@/lib/mailbox/connections'
import { GMAIL_READ_SCOPES } from '@/lib/mailbox/gmail'
import { MAILBOX_RETURN, mailboxRedirectUri, setStateCookie } from '@/lib/mailbox/oauth'

/** Start connecting the signed-in member's own Gmail with read access (mailbox reading). */
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const access = await assertWriteAccess(admin, user.id)
  if (access instanceof NextResponse) return access
  if (!(await mailboxReadingEnabled(admin, access.fundId))) {
    return NextResponse.json({ error: 'Mailbox reading is turned off for this fund. An admin turns it on in Settings.' }, { status: 403 })
  }
  const creds = await getGoogleCredentials(admin, access.fundId)
  if (!creds) return NextResponse.json({ error: 'Google sign-in is not set up. An admin adds the Google client id and secret in Settings.' }, { status: 400 })
  const encryptionKey = process.env.ENCRYPTION_KEY
  if (!encryptionKey) return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })

  const tx = createGoogleOAuthTransaction({ encryptionKey, fundId: access.fundId, returnTo: MAILBOX_RETURN, userId: user.id })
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
