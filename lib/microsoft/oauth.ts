// Microsoft 365 (Outlook) sign-in for sending a fund's email through its own mailbox.
//
// One admin connects a work or school account per fund, the same way Gmail works: the app keeps an
// encrypted refresh token and sends through Microsoft Graph `sendMail` as that mailbox, so replies
// come back to the person's own Outlook inbox and each email sits in their Sent Items.
//
// Delegated permissions only: `Mail.Send` (send as the signed-in user, or a mailbox they have Send As
// rights on), `User.Read` (the account's address, to show which mailbox is connected) and
// `offline_access` (a refresh token, so sends keep working after the sign-in). Most company tenants
// stop users approving apps themselves, so an IT admin grants consent once in Entra ID; the Settings
// page links to the admin-consent screen when Microsoft answers "needs admin approval".

import type { SupabaseClient } from '@supabase/supabase-js'

export const MICROSOFT_OAUTH_STATE_COOKIE = 'microsoft_oauth_state'
export const MICROSOFT_CALLBACK_PATH = '/api/auth/microsoft/callback'
export const MICROSOFT_SCOPES = ['offline_access', 'openid', 'email', 'User.Read', 'Mail.Send']

/** Work and school accounts from any tenant. A fund can pin its own tenant id instead. */
export const DEFAULT_MICROSOFT_TENANT = 'organizations'

const LOGIN_HOST = 'https://login.microsoftonline.com'

export interface MicrosoftCredentials {
  clientId: string
  clientSecret: string
  tenant: string
}

/** A tenant id (GUID), a verified domain, or one of Microsoft's multi-tenant aliases. */
export function normalizeTenant(value: string | null | undefined): string {
  const v = (value ?? '').trim().toLowerCase()
  if (!v) return DEFAULT_MICROSOFT_TENANT
  return /^[a-z0-9.-]+$/.test(v) ? v : DEFAULT_MICROSOFT_TENANT
}

export function authorizeUrl(tenant: string): string {
  return `${LOGIN_HOST}/${encodeURIComponent(normalizeTenant(tenant))}/oauth2/v2.0/authorize`
}

export function tokenUrl(tenant: string): string {
  return `${LOGIN_HOST}/${encodeURIComponent(normalizeTenant(tenant))}/oauth2/v2.0/token`
}

/**
 * The screen where a tenant's IT admin approves the app for everyone in it. With the multi-tenant
 * aliases Microsoft asks the admin to sign in and picks their tenant from the account.
 */
export function adminConsentUrl(clientId: string, tenant: string, redirectUri: string): string {
  const t = normalizeTenant(tenant)
  const consentTenant = t === 'common' || t === 'consumers' ? 'organizations' : t
  const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri })
  return `${LOGIN_HOST}/${encodeURIComponent(consentTenant)}/adminconsent?${params.toString()}`
}

/** The app's public origin, normalized the same way for the authorize request and the token exchange. */
export function appBaseUrl(): string {
  let baseUrl = process.env.NEXT_PUBLIC_APP_URL
    ? process.env.NEXT_PUBLIC_APP_URL
    : process.env.VERCEL_URL
      ? `https://${process.env.VERCEL_URL}`
      : 'http://localhost:3000'
  baseUrl = baseUrl.replace(/\/$/, '')
  if (baseUrl.startsWith('http://') && !baseUrl.startsWith('http://localhost')) {
    baseUrl = baseUrl.replace(/^http:\/\//, 'https://')
  }
  return baseUrl
}

export function microsoftRedirectUri(): string {
  return `${appBaseUrl()}${MICROSOFT_CALLBACK_PATH}`
}

/**
 * A fund's Microsoft app registration: from Settings, else MICROSOFT_CLIENT_ID /
 * MICROSOFT_CLIENT_SECRET / MICROSOFT_TENANT_ID. As with Google, a client id saved in Settings still
 * pairs with an environment secret.
 */
export async function getMicrosoftCredentials(admin: SupabaseClient, fundId: string): Promise<MicrosoftCredentials | null> {
  const { data: settings } = await (admin as any)
    .from('fund_settings')
    .select('microsoft_client_id, microsoft_client_secret_encrypted, microsoft_tenant_id, encryption_key_encrypted')
    .eq('fund_id', fundId)
    .maybeSingle()

  const { envCredential } = await import('@/lib/credentials/env')
  const tenant = normalizeTenant(settings?.microsoft_tenant_id || process.env.MICROSOFT_TENANT_ID)

  if (settings?.microsoft_client_id && settings?.microsoft_client_secret_encrypted && settings?.encryption_key_encrypted) {
    const kek = process.env.ENCRYPTION_KEY
    if (kek) {
      const { decrypt } = await import('@/lib/crypto')
      const dek = decrypt(settings.encryption_key_encrypted, kek)
      return { clientId: settings.microsoft_client_id, clientSecret: decrypt(settings.microsoft_client_secret_encrypted, dek), tenant }
    }
  }

  const clientId = settings?.microsoft_client_id || envCredential('microsoft_client_id')
  const clientSecret = envCredential('microsoft_client_secret')
  if (clientId && clientSecret) return { clientId, clientSecret, tenant }
  return null
}

export interface MicrosoftTokens {
  accessToken: string
  /** Microsoft usually rotates the refresh token on every use; save it when present. */
  refreshToken: string | null
}

/** Why a token request failed, in words an admin can act on. */
export function tokenErrorMessage(body: string): string {
  let code = ''
  let description = ''
  try {
    const parsed = JSON.parse(body) as { error?: string; error_description?: string }
    code = parsed.error ?? ''
    description = parsed.error_description ?? ''
  } catch {
    description = body
  }
  if (code === 'invalid_grant' || /AADSTS70008|AADSTS700082|AADSTS50173/.test(description)) {
    return 'The Outlook connection has expired or was revoked. An admin needs to reconnect Outlook in Settings.'
  }
  if (/AADSTS65001/.test(description)) {
    return 'Microsoft needs an admin of your organization to approve this app before it can send. Use "Admin approval" in Settings.'
  }
  if (/AADSTS7000215|AADSTS7000222/.test(description)) {
    return 'The Microsoft client secret is wrong or has expired. Update it in Settings.'
  }
  const firstLine = description.split(/\r?\n/)[0]?.trim()
  return `Microsoft sign-in failed${code ? ` (${code})` : ''}${firstLine ? `: ${firstLine}` : ''}`
}

export async function refreshMicrosoftToken(refreshToken: string, creds: MicrosoftCredentials): Promise<MicrosoftTokens> {
  const res = await fetch(tokenUrl(creds.tenant), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      scope: MICROSOFT_SCOPES.join(' '),
    }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(tokenErrorMessage(text))
  const data = JSON.parse(text) as { access_token?: string; refresh_token?: string }
  if (!data.access_token) throw new Error('Microsoft returned no access token.')
  return { accessToken: data.access_token, refreshToken: data.refresh_token ?? null }
}
