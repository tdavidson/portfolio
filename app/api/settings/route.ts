import { NextRequest, NextResponse } from 'next/server'
import { credentialSources, hasCredential } from '@/lib/credentials/env'
import { expireTag } from '@/lib/cache/tags'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { APP_VERSION } from '@/lib/version'
import { getUpdateAvailable } from '@/lib/cache/layout'
import { encrypt } from '@/lib/crypto'
import { OUTBOUND_PROVIDERS } from '@/lib/email'
import { randomBytes } from 'crypto'
import { dbError } from '@/lib/api-error'
import { logActivity } from '@/lib/activity'
import { DEFAULT_FEATURE_VISIBILITY } from '@/lib/types/features'
import { forgetFundCurrency } from '@/lib/accounting/currency'
import { isLotMethod, LOT_METHODS } from '@/lib/portfolio/lots'
import { validateBaseUrlResolved } from '@/lib/validate-url'
import type { FeatureKey, FeatureVisibility, FeatureVisibilityMap } from '@/lib/types/features'
import { AUTH_TITLE_MAX } from '@/lib/auth-brand-shared'
import { isAIMode } from '@/lib/ai/capabilities'
import { portalSwitchUpdates } from '@/lib/lps/portal-access'
import { isSafeLogoDataUri } from '@/lib/vehicle-letterhead'

// GET — returns fund settings (safe fields only)
export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()

  const { data: membership } = await admin
    .from('fund_members')
    .select('fund_id, role, display_name')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 404 })

  // `select('*')`, deliberately, rather than naming the ~45 columns this route serves.
  //
  // Postgres rejects a SELECT that names one column it doesn't have (42703), and
  // supabase-js reports that as `{ data: null }` without throwing — so with an explicit
  // column list, a single unapplied migration made EVERY field on the settings page fall
  // through to its `?? default`. A configured Claude key read as "no key configured", the
  // inbound-email provider as "None (disabled)", Google Drive as "None (database only)",
  // and `feature_visibility` as the defaults — all while the row sat intact in the table,
  // one Save away from being overwritten with those blanks. (That was `lot_method`, from
  // 20260822000001_income_and_lot_basis.sql, on a database that hadn't run it.)
  //
  // A star select can't fail that way: it returns whatever columns exist, so a column
  // added by a pending migration is simply `undefined` and degrades to its own default,
  // leaving every other setting correct. The response below is still an explicit
  // allowlist — nothing reaches the client just because it's in the table — so the cost
  // is a few unread columns on the wire, which is the right trade for a settings page
  // that can't silently blank itself. Anything genuinely secret is stored encrypted and
  // exposed here only as a `!!has…` boolean, as before.
  const [{ data: fund }, { data: settings }, { data: senders }, { data: intake }] = await Promise.all([
    // Star for the same reason: contact_email ships in 20261013160000_letterhead_email.sql.
    (admin as any).from('funds').select('*').eq('id', membership.fund_id).single(),
    (admin as any).from('fund_settings').select('*').eq('fund_id', membership.fund_id).maybeSingle(),
    admin.from('authorized_senders').select('id, email, label, created_at').eq('fund_id', membership.fund_id).order('email'),
    // The deal intake mailbox's address (lib/mailbox, purpose 'intake'): where pitches go, shown on Deals.
    (admin as any).from('mailbox_connections').select('email, mailbox_address').eq('fund_id', membership.fund_id).eq('purpose', 'intake').maybeSingle()
      .then((r: any) => r, () => ({ data: null })),
  ])

  // Decrypt webhook token if encrypted; fall back to plaintext for legacy
  let webhookToken = ''
  if (membership.role === 'admin' && settings) {
    if (settings.postmark_webhook_token_encrypted && settings.encryption_key_encrypted) {
      try {
        const kek = process.env.ENCRYPTION_KEY
        if (kek) {
          const { decrypt } = await import('@/lib/crypto')
          const dek = decrypt(settings.encryption_key_encrypted, kek)
          webhookToken = decrypt(settings.postmark_webhook_token_encrypted, dek)
        }
      } catch {
        webhookToken = settings.postmark_webhook_token ?? ''
      }
    } else {
      webhookToken = settings.postmark_webhook_token ?? ''
    }
  }

  return NextResponse.json({
    fundId: fund?.id,
    fundName: fund?.name,
    fundLogo: fund?.logo_url ?? null,
    fundAddress: fund?.address ?? null,
    // The letterhead email every LP document prints under the address, unless a vehicle sets its own.
    fundContactEmail: fund?.contact_email ?? null,
    // Ship in 20261005120000_sign_in_branding.sql; absent, they read as unset.
    signInLogo: settings?.sign_in_logo ?? null,
    signInTitle: settings?.sign_in_title ?? null,
    postmarkInboundAddress: settings?.postmark_inbound_address ?? '',
    dealIntakeAddress: intake ? (intake.mailbox_address || intake.email) : '',
    postmarkWebhookToken: webhookToken,
    hasClaudeKey: hasCredential(settings, 'anthropic'),
    claudeModel: settings?.claude_model ?? '',
    hasOpenAIKey: hasCredential(settings, 'openai'),
    openaiModel: settings?.openai_model ?? '',
    defaultAIProvider: settings?.default_ai_provider ?? 'anthropic',
    // Ships in 20261013170000_fund_settings_ai_mode.sql; absent, it reads as not chosen.
    aiMode: settings?.ai_mode ?? null,
    hasOpenRouterKey: hasCredential(settings, 'openrouter'),
    openrouterModel: settings?.openrouter_model ?? '',
    openrouterBaseUrl: settings?.openrouter_base_url ?? '',
    retainResolvedReviews: settings?.retain_resolved_reviews ?? true,
    // Ships in 20261209170000_unusual_value_reviews.sql; absent, the check reads as on.
    unusualValueChecks: settings?.unusual_value_checks !== false,
    resolvedReviewsTtlDays: settings?.resolved_reviews_ttl_days ?? null,
    senders: senders ?? [],
    googleDriveConnected: !!settings?.google_refresh_token_encrypted,
    googleDriveFolderId: settings?.google_drive_folder_id ?? null,
    googleDriveFolderName: settings?.google_drive_folder_name ?? null,
    hasGoogleCredentials: hasCredential(settings, 'google_client_id') && hasCredential(settings, 'google_client_secret'),
    googleClientId: settings?.google_client_id ?? '',
    // Outlook (Microsoft 365) sending; the columns ship in 20261202150000_outlook_and_company_followups.sql.
    outlookConnected: !!settings?.microsoft_refresh_token_encrypted,
    outlookAccountEmail: settings?.microsoft_account_email ?? null,
    outlookSendAs: settings?.outlook_send_as ?? null,
    hasMicrosoftCredentials: hasCredential(settings, 'microsoft_client_id') && hasCredential(settings, 'microsoft_client_secret'),
    microsoftClientId: settings?.microsoft_client_id ?? '',
    microsoftTenantId: settings?.microsoft_tenant_id ?? '',
    aiSummaryPrompt: settings?.ai_summary_prompt ?? null,
    companyNewsEnabled: !!settings?.company_news_enabled,
    companyNewsMonthlyTokenCap: settings?.company_news_monthly_token_cap ?? null,
    outboundEmailProvider: settings?.outbound_email_provider ?? null,
    asksEmailProvider: settings?.asks_email_provider ?? null,
    approvalEmailSubject: settings?.approval_email_subject ?? null,
    approvalEmailBody: settings?.approval_email_body ?? null,
    systemEmailFromName: settings?.system_email_from_name ?? null,
    systemEmailFromAddress: settings?.system_email_from_address ?? null,
    hasResendKey: hasCredential(settings, 'resend'),
    hasPostmarkServerToken: hasCredential(settings, 'postmark_server'),
    inboundEmailProvider: settings?.inbound_email_provider ?? null,
    resendInboundDomain: settings?.resend_inbound_domain ?? '',
    hasResendWebhookSecret: hasCredential(settings, 'resend_webhook'),
    // Which of those come from the deployment's environment rather than Settings (presence only).
    credentialSources: credentialSources(settings),
    fileStorageProvider: settings?.file_storage_provider ?? null,
    analyticsFathomSiteId: settings?.analytics_fathom_site_id ?? null,
    analyticsGaMeasurementId: settings?.analytics_ga_measurement_id ?? null,
    currency: settings?.currency ?? 'USD',
    lotMethod: settings?.lot_method ?? 'fifo',
    disableUserTracking: settings?.disable_user_tracking ?? false,
    featureVisibility: { ...DEFAULT_FEATURE_VISIBILITY, ...(settings?.feature_visibility as Partial<FeatureVisibilityMap> | null) },
    dealThesis: settings?.deal_thesis ?? null,
    dealScreeningPrompt: settings?.deal_screening_prompt ?? null,
    dealIntakeEnabled: settings?.deal_intake_enabled ?? false,
    dealsDefaultVehicleId: settings?.deals_default_vehicle_id ?? null,
    // Only the hash is stored, so the token itself can't be shown after minting — expose whether
    // one is active; the plaintext URL is surfaced once, from the mint response.
    hasSubmissionToken: !!settings?.deal_submission_token,
    lpPortalEnabled: settings?.lp_portal_enabled ?? false,
    // Both ship in later migrations; absent, they read as off — see the star select above.
    affinityMcpEnabled: !!settings?.affinity_mcp_enabled,
    agentApiEnabled: !!settings?.agent_api_enabled,
    lpAgentEnabled: !!settings?.lp_agent_enabled,
    lpPortalShowIrr: !!settings?.lp_portal_show_irr,
    displayName: membership.display_name ?? '',
    isAdmin: membership.role === 'admin',
    userId: user.id,
    appVersion: APP_VERSION,
    updateAvailable: membership.role === 'admin' ? await getUpdateAvailable() : false,
  })
}

// PATCH — update fund settings
export async function PATCH(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const { data: membership } = await admin
    .from('fund_members')
    .select('fund_id, role')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 404 })

  const body = await req.json()
  const { fundName, fundLogo, fundAddress, fundContactEmail, signInLogo, signInTitle, postmarkInboundAddress, claudeApiKey, claudeModel, retainResolvedReviews, unusualValueChecks, resolvedReviewsTtlDays, googleClientId, googleClientSecret, aiSummaryPrompt, displayName, outboundEmailProvider, asksEmailProvider, approvalEmailSubject, approvalEmailBody, systemEmailFromName, systemEmailFromAddress, resendApiKey, postmarkServerToken, microsoftClientId, microsoftClientSecret, microsoftTenantId, outlookSendAs, inboundEmailProvider, resendInboundDomain, resendWebhookSecret, fileStorageProvider, openaiApiKey, openaiModel, defaultAIProvider, openrouterApiKey, openrouterModel, openrouterBaseUrl, aiMode, analyticsFathomSiteId, analyticsGaMeasurementId, analyticsCustomHeadScript, currency, lotMethod, disableUserTracking, featureVisibility, dealThesis, dealScreeningPrompt, dealIntakeEnabled, dealsDefaultVehicleId, lpPortalEnabled, affinityMcpEnabled, agentApiEnabled, lpAgentEnabled, lpPortalShowIrr, companyNewsEnabled, companyNewsMonthlyTokenCap } = body

  // Update display name on fund_members (any user can do this)
  if (displayName !== undefined) {
    await admin.from('fund_members').update({ display_name: displayName?.trim() || null }).eq('fund_id', membership.fund_id).eq('user_id', user.id)
  }

  // All other settings require admin role
  const hasAdminFields = fundName !== undefined || fundLogo !== undefined || fundAddress !== undefined || fundContactEmail !== undefined ||
    signInLogo !== undefined || signInTitle !== undefined || postmarkInboundAddress !== undefined ||
    claudeApiKey !== undefined || claudeModel !== undefined || retainResolvedReviews !== undefined || unusualValueChecks !== undefined ||
    resolvedReviewsTtlDays !== undefined || googleClientId !== undefined || googleClientSecret !== undefined ||
    aiSummaryPrompt !== undefined || companyNewsEnabled !== undefined || companyNewsMonthlyTokenCap !== undefined || outboundEmailProvider !== undefined || asksEmailProvider !== undefined ||
    approvalEmailSubject !== undefined || approvalEmailBody !== undefined ||
    systemEmailFromName !== undefined || systemEmailFromAddress !== undefined || resendApiKey !== undefined ||
    postmarkServerToken !== undefined || inboundEmailProvider !== undefined ||
    microsoftClientId !== undefined || microsoftClientSecret !== undefined || microsoftTenantId !== undefined || outlookSendAs !== undefined || resendInboundDomain !== undefined ||
    resendWebhookSecret !== undefined ||
    fileStorageProvider !== undefined ||
    openaiApiKey !== undefined || openaiModel !== undefined || defaultAIProvider !== undefined ||
    openrouterApiKey !== undefined || openrouterModel !== undefined || openrouterBaseUrl !== undefined ||
    aiMode !== undefined || analyticsFathomSiteId !== undefined || analyticsGaMeasurementId !== undefined ||
    analyticsCustomHeadScript !== undefined || currency !== undefined || lotMethod !== undefined ||
    disableUserTracking !== undefined || featureVisibility !== undefined ||
    dealThesis !== undefined || dealScreeningPrompt !== undefined ||
    dealIntakeEnabled !== undefined || dealsDefaultVehicleId !== undefined || lpPortalEnabled !== undefined || affinityMcpEnabled !== undefined ||
    agentApiEnabled !== undefined || lpAgentEnabled !== undefined || lpPortalShowIrr !== undefined

  if (hasAdminFields && membership.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }

  // Update fund name
  if (fundName !== undefined) {
    if (!fundName?.trim()) return NextResponse.json({ error: 'Fund name cannot be empty' }, { status: 400 })
    await admin.from('funds').update({ name: fundName.trim() }).eq('id', membership.fund_id)
  }

  // Update fund logo
  if (fundLogo !== undefined) {
    if (fundLogo !== null) {
      if (!isSafeLogoDataUri(fundLogo)) {
        return NextResponse.json({ error: 'Logo must be a base64 data:image/ URL' }, { status: 400 })
      }
      if (fundLogo.length > 200 * 1024) {
        return NextResponse.json({ error: 'Logo must be under 200KB' }, { status: 400 })
      }
    }
    await admin.from('funds').update({ logo_url: fundLogo }).eq('id', membership.fund_id)
  }

  // Update fund address
  if (fundAddress !== undefined) {
    await admin.from('funds').update({ address: fundAddress?.trim() || null }).eq('id', membership.fund_id)
  }

  // Update the fund's letterhead email
  if (fundContactEmail !== undefined) {
    const v = typeof fundContactEmail === 'string' ? fundContactEmail.trim() : ''
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return NextResponse.json({ error: 'Email is not a valid address' }, { status: 400 })
    const { error } = await (admin as any).from('funds').update({ contact_email: v || null }).eq('id', membership.fund_id)
    if (error) return NextResponse.json({ error: 'Could not save the email. Has 20261013160000_letterhead_email.sql been applied?' }, { status: 500 })
  }

  // Update fund_settings
  const settingsUpdates: Record<string, unknown> = {}

  // The sign-in screens' logo and text (components/auth-brand.tsx). Null clears either: no
  // logo shows Hemrock's mark, no text shows none.
  if (signInLogo !== undefined) {
    if (signInLogo !== null) {
      if (!isSafeLogoDataUri(signInLogo)) {
        return NextResponse.json({ error: 'Sign-in logo must be a data:image/ URL' }, { status: 400 })
      }
      if (signInLogo.length > 200 * 1024) {
        return NextResponse.json({ error: 'Sign-in logo must be under 200KB' }, { status: 400 })
      }
    }
    settingsUpdates.sign_in_logo = signInLogo
  }
  if (signInTitle !== undefined) {
    if (signInTitle !== null && typeof signInTitle !== 'string') {
      return NextResponse.json({ error: 'Sign-in text must be a string' }, { status: 400 })
    }
    const title = signInTitle?.trim() || null
    if (title && title.length > AUTH_TITLE_MAX) {
      return NextResponse.json({ error: `Sign-in text must be ${AUTH_TITLE_MAX} characters or fewer` }, { status: 400 })
    }
    settingsUpdates.sign_in_title = title
  }

  if (postmarkInboundAddress !== undefined) {
    settingsUpdates.postmark_inbound_address = postmarkInboundAddress?.trim().toLowerCase() || null
  }

  if (retainResolvedReviews !== undefined) {
    settingsUpdates.retain_resolved_reviews = retainResolvedReviews
  }

  if (unusualValueChecks !== undefined) {
    settingsUpdates.unusual_value_checks = unusualValueChecks === true
  }

  if (resolvedReviewsTtlDays !== undefined) {
    settingsUpdates.resolved_reviews_ttl_days = resolvedReviewsTtlDays
  }

  if (claudeModel !== undefined) {
    settingsUpdates.claude_model = claudeModel.trim() || null
  }

  if (aiSummaryPrompt !== undefined) {
    settingsUpdates.ai_summary_prompt = aiSummaryPrompt?.trim() || null
  }

  if (companyNewsEnabled !== undefined) settingsUpdates.company_news_enabled = companyNewsEnabled === true
  if (companyNewsMonthlyTokenCap !== undefined) {
    const n = companyNewsMonthlyTokenCap === null || companyNewsMonthlyTokenCap === '' ? null : Math.round(Number(companyNewsMonthlyTokenCap))
    if (n !== null && (!Number.isFinite(n) || n < 0)) return NextResponse.json({ error: 'The monthly token cap must be a whole number of tokens, or empty for no cap.' }, { status: 400 })
    settingsUpdates.company_news_monthly_token_cap = n
  }

  // The fund's one data key (DEK), unwrapped once per request. Every secret in fund_settings is
  // encrypted under it, so a save must REUSE the stored key: minting a fresh one re-wraps only the
  // secret being saved and leaves every other one undecryptable. Saving the Claude key used to do
  // exactly that, which broke the Postmark webhook token, Drive and the other providers' keys.
  let fundDekValue: string | null = null
  const fundDek = async (): Promise<string | null> => {
    if (fundDekValue) return fundDekValue
    const kek = process.env.ENCRYPTION_KEY
    if (!kek) return null
    const { data: existing } = await admin
      .from('fund_settings')
      .select('encryption_key_encrypted')
      .eq('fund_id', membership.fund_id)
      .single()
    if (existing?.encryption_key_encrypted) {
      const { decrypt } = await import('@/lib/crypto')
      fundDekValue = decrypt(existing.encryption_key_encrypted, kek)
    } else {
      fundDekValue = randomBytes(32).toString('hex')
      settingsUpdates.encryption_key_encrypted = encrypt(fundDekValue, kek)
    }
    return fundDekValue
  }
  const MISSING_KEK = () => NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })

  // Update Claude API key with envelope encryption
  if (claudeApiKey !== undefined && claudeApiKey.trim()) {
    const dek = await fundDek()
    if (!dek) return MISSING_KEK()
    settingsUpdates.claude_api_key_encrypted = encrypt(claudeApiKey.trim(), dek)
  }

  // Update Google OAuth credentials
  if (googleClientId !== undefined) {
    settingsUpdates.google_client_id = googleClientId?.trim() || null
  }
  if (googleClientSecret !== undefined) {
    if (!googleClientSecret.trim()) {
      // Clear the secret
      settingsUpdates.google_client_secret_encrypted = null
    } else {
      const dek = await fundDek()
      if (!dek) return MISSING_KEK()
      settingsUpdates.google_client_secret_encrypted = encrypt(googleClientSecret.trim(), dek)
    }
  }

  // Microsoft (Outlook) app registration: id and tenant in the clear, the secret encrypted like Google's.
  if (microsoftClientId !== undefined) {
    settingsUpdates.microsoft_client_id = typeof microsoftClientId === 'string' && microsoftClientId.trim() ? microsoftClientId.trim() : null
  }
  if (microsoftTenantId !== undefined) {
    const tenant = typeof microsoftTenantId === 'string' ? microsoftTenantId.trim() : ''
    if (tenant && !/^[A-Za-z0-9.-]+$/.test(tenant)) {
      return NextResponse.json({ error: 'Tenant must be a tenant id, a domain, or "organizations".' }, { status: 400 })
    }
    settingsUpdates.microsoft_tenant_id = tenant || null
  }
  if (microsoftClientSecret !== undefined) {
    if (typeof microsoftClientSecret !== 'string' || !microsoftClientSecret.trim()) {
      settingsUpdates.microsoft_client_secret_encrypted = null
    } else {
      const dek = await fundDek()
      if (!dek) return MISSING_KEK()
      settingsUpdates.microsoft_client_secret_encrypted = encrypt(microsoftClientSecret.trim(), dek)
    }
  }
  if (outlookSendAs !== undefined) {
    const sendAs = typeof outlookSendAs === 'string' ? outlookSendAs.trim() : ''
    if (sendAs && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(sendAs)) {
      return NextResponse.json({ error: 'The send-as mailbox is not a valid email address.' }, { status: 400 })
    }
    settingsUpdates.outlook_send_as = sendAs || null
  }

  // Update outbound email provider
  if (outboundEmailProvider !== undefined) {
    if (outboundEmailProvider && !(OUTBOUND_PROVIDERS as readonly string[]).includes(outboundEmailProvider)) {
      return NextResponse.json({ error: `Unknown email provider: ${outboundEmailProvider}` }, { status: 400 })
    }
    settingsUpdates.outbound_email_provider = outboundEmailProvider || null
  }

  // Update asks email provider
  if (asksEmailProvider !== undefined) {
    if (asksEmailProvider && !(OUTBOUND_PROVIDERS as readonly string[]).includes(asksEmailProvider)) {
      return NextResponse.json({ error: `Unknown email provider: ${asksEmailProvider}` }, { status: 400 })
    }
    settingsUpdates.asks_email_provider = asksEmailProvider || null
  }

  // Update approval email template
  if (approvalEmailSubject !== undefined) {
    settingsUpdates.approval_email_subject = approvalEmailSubject?.trim() || null
  }
  if (approvalEmailBody !== undefined) {
    settingsUpdates.approval_email_body = approvalEmailBody?.trim() || null
  }

  // Update system email from name/address
  if (systemEmailFromName !== undefined) {
    settingsUpdates.system_email_from_name = systemEmailFromName?.trim() || null
  }
  if (systemEmailFromAddress !== undefined) {
    settingsUpdates.system_email_from_address = systemEmailFromAddress?.trim() || null
  }

  // Update Resend API key
  if (resendApiKey !== undefined && resendApiKey.trim()) {
    const dek = await fundDek()
    if (!dek) return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })
    settingsUpdates.resend_api_key_encrypted = encrypt(resendApiKey.trim(), dek)
  }

  // Update Postmark server token
  if (postmarkServerToken !== undefined && postmarkServerToken.trim()) {
    const dek = await fundDek()
    if (!dek) return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })
    settingsUpdates.postmark_server_token_encrypted = encrypt(postmarkServerToken.trim(), dek)
  }

  // Update inbound email provider
  if (inboundEmailProvider !== undefined) {
    settingsUpdates.inbound_email_provider = inboundEmailProvider || null
  }

  // Update Resend inbound domain
  if (resendInboundDomain !== undefined) {
    settingsUpdates.resend_inbound_domain = resendInboundDomain?.trim().toLowerCase() || null
  }

  // Update Resend webhook signing secret
  if (resendWebhookSecret !== undefined && resendWebhookSecret.trim()) {
    const dek = await fundDek()
    if (!dek) return NextResponse.json({ error: 'Server misconfiguration: ENCRYPTION_KEY not set' }, { status: 500 })
    settingsUpdates.resend_webhook_secret_encrypted = encrypt(resendWebhookSecret.trim(), dek)
  }

  // Update file storage provider
  if (fileStorageProvider !== undefined) {
    settingsUpdates.file_storage_provider = fileStorageProvider || null
  }

  // Update OpenAI API key with envelope encryption
  if (openaiApiKey !== undefined && openaiApiKey.trim()) {
    const dek = await fundDek()
    if (!dek) return MISSING_KEK()
    settingsUpdates.openai_api_key_encrypted = encrypt(openaiApiKey.trim(), dek)
  }

  // Update OpenAI model
  if (openaiModel !== undefined) {
    settingsUpdates.openai_model = openaiModel.trim() || null
  }

  // Update OpenRouter (OpenAI-compatible) settings — key uses envelope encryption.
  if (openrouterApiKey !== undefined && openrouterApiKey.trim()) {
    const dek = await fundDek()
    if (!dek) return MISSING_KEK()
    settingsUpdates.openrouter_api_key_encrypted = encrypt(openrouterApiKey.trim(), dek)
  }
  if (openrouterModel !== undefined) {
    settingsUpdates.openrouter_model = openrouterModel.trim() || null
  }
  if (openrouterBaseUrl !== undefined) {
    const trimmed = openrouterBaseUrl?.trim() || null
    if (trimmed) {
      const validation = await validateBaseUrlResolved(trimmed)
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 })
      }
    }
    settingsUpdates.openrouter_base_url = trimmed
  }

  // Update default AI provider
  if (defaultAIProvider !== undefined) {
    const validProviders = ['anthropic', 'openai', 'openrouter']
    if (!validProviders.includes(defaultAIProvider)) {
      return NextResponse.json({ error: 'Invalid AI provider.' }, { status: 400 })
    }
    settingsUpdates.default_ai_provider = defaultAIProvider
  }

  // How AI runs here: with a server key, or through the admin's own assistant (lib/ai/capabilities.ts).
  if (aiMode !== undefined) {
    if (aiMode !== null && !isAIMode(aiMode)) {
      return NextResponse.json({ error: 'Invalid AI mode.' }, { status: 400 })
    }
    settingsUpdates.ai_mode = aiMode
  }

  // Update analytics settings
  if (analyticsFathomSiteId !== undefined) {
    settingsUpdates.analytics_fathom_site_id = analyticsFathomSiteId?.trim() || null
  }
  if (analyticsGaMeasurementId !== undefined) {
    settingsUpdates.analytics_ga_measurement_id = analyticsGaMeasurementId?.trim() || null
  }

  // Update fund currency
  if (currency !== undefined) {
    const supported = ['USD','EUR','GBP','CHF','CAD','AUD','JPY','CNY','INR','SGD','HKD','SEK','NOK','DKK','NZD','BRL','ZAR','ILS','KRW']
    if (!supported.includes(currency)) {
      return NextResponse.json({ error: 'Unsupported currency code' }, { status: 400 })
    }
    settingsUpdates.currency = currency
    // The ledger denominates every posting in the fund's currency and memoizes it. Drop the
    // memo, or entries written for the rest of this process's life would carry the old one.
    forgetFundCurrency(membership.fund_id)
  }

  // Which purchase lot a disposal draws its basis from. A POLICY ELECTION, applied consistently:
  // changing it does not restate anything already recorded — every cost_basis_exited on the books
  // stays exactly as it was — it changes what the close proposes and reconciles against from here.
  if (lotMethod !== undefined) {
    if (!isLotMethod(lotMethod)) {
      return NextResponse.json(
        { error: `Unsupported lot method. Choose one of: ${LOT_METHODS.join(', ')}.` },
        { status: 400 },
      )
    }
    settingsUpdates.lot_method = lotMethod
  }

  if (disableUserTracking !== undefined) {
    settingsUpdates.disable_user_tracking = disableUserTracking
  }

  if (dealThesis !== undefined) {
    settingsUpdates.deal_thesis = dealThesis?.trim() || null
  }
  if (dealScreeningPrompt !== undefined) {
    settingsUpdates.deal_screening_prompt = dealScreeningPrompt?.trim() || null
  }
  if (dealIntakeEnabled !== undefined) {
    settingsUpdates.deal_intake_enabled = !!dealIntakeEnabled
  }
  if (dealsDefaultVehicleId !== undefined) {
    // One of this fund's entities, or null (unassigned: admins triage).
    if (dealsDefaultVehicleId !== null) {
      const { data: v } = await (admin as any).from('fund_vehicles').select('id').eq('id', String(dealsDefaultVehicleId)).eq('fund_id', membership.fund_id).maybeSingle()
      if (!v) return NextResponse.json({ error: 'Entity not found' }, { status: 400 })
    }
    settingsUpdates.deals_default_vehicle_id = dealsDefaultVehicleId === null ? null : String(dealsDefaultVehicleId)
  }
  // The LP portal and investor-connector switches (lib/lps/portal-access.ts, shared with
  // lp_portal_settings). The connector lets investors connect an assistant to their own portal
  // (app/api/portal/mcp): separate from the agent API below, which is the fund's own; off by
  // default, inert unless the LP portal is on too, and checked live on every call.
  Object.assign(settingsUpdates, portalSwitchUpdates({ lpPortalEnabled, lpAgentEnabled, lpPortalShowIrr }))
  // Which Affinity transport the diligence assistant uses: Affinity's hosted MCP server
  // (richer, live) or this app's three REST tools. Fund-wide, because it changes what
  // every member's assistant can reach — but each member still authenticates with their
  // OWN key, so nobody sees CRM records they couldn't open in Affinity themselves.
  if (affinityMcpEnabled !== undefined) {
    settingsUpdates.affinity_mcp_enabled = !!affinityMcpEnabled
  }

  // The master switch for the entire agent surface: the MCP endpoint (OAuth and
  // static-key alike), the REST agent endpoint, API-key creation, and the OAuth
  // consent screen. Admin-only (enforced by hasAdminFields above) and off by
  // default — this is the switch that decides whether anything outside the app can
  // read the ledger or post to it.
  //
  // Turning it OFF does not revoke keys or tokens; it makes them inert. Every
  // request re-checks this flag, so the surface goes dark immediately and comes
  // back exactly as it was if the admin changes their mind.
  if (agentApiEnabled !== undefined) {
    settingsUpdates.agent_api_enabled = !!agentApiEnabled
  }

  // Update feature visibility
  if (featureVisibility !== undefined) {
    // `hidden` stays accepted so stored rows keep working — it resolves identically to `off` and
    // is no longer offered in the UI. `off` is accepted for EVERY feature now: it used to be
    // silently dropped for all but four, which meant the button appeared to work and didn't.
    const validLevels: FeatureVisibility[] = ['everyone', 'admin', 'hidden', 'off']
    const validKeys = Object.keys(DEFAULT_FEATURE_VISIBILITY) as FeatureKey[]
    const merged: FeatureVisibilityMap = { ...DEFAULT_FEATURE_VISIBILITY }
    for (const [k, v] of Object.entries(featureVisibility)) {
      if (!validKeys.includes(k as FeatureKey)) continue
      if (!validLevels.includes(v as FeatureVisibility)) continue
      merged[k as FeatureKey] = v as FeatureVisibility
    }
    settingsUpdates.feature_visibility = merged
  }

  // An inbound domain or address belongs to one fund: another fund's mail must not route here.
  for (const column of ['resend_inbound_domain', 'postmark_inbound_address'] as const) {
    const value = settingsUpdates[column]
    if (typeof value !== 'string' || !value) continue
    const { data: taken } = await (admin as any).from('fund_settings').select('fund_id')
      .ilike(column, value.replace(/[\\%_]/g, c => `\\${c}`)).neq('fund_id', membership.fund_id).limit(1)
    if (((taken as unknown[]) ?? []).length > 0) {
      return NextResponse.json({ error: 'Another fund already uses that inbound address. Choose a different one.' }, { status: 409 })
    }
  }

  if (Object.keys(settingsUpdates).length > 0) {
    const { error } = await admin
      .from('fund_settings')
      .update(settingsUpdates)
      .eq('fund_id', membership.fund_id)

    // The unique indexes (20261101210000) catch a race the check above missed.
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'Another fund already uses that inbound address. Choose a different one.' }, { status: 409 })
    }
    if (error) return dbError(error, 'settings')
  }

  logActivity(admin, membership.fund_id, user.id, 'settings.update', {})

  expireTag('fund-data')
  expireTag('fund-settings')

  return NextResponse.json({ ok: true })
}

// DELETE — delete all fund data
export async function DELETE(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(createAdminClient(), user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const { confirm } = await req.json()
  if (confirm !== 'DELETE ALL DATA') {
    return NextResponse.json({ error: 'Confirmation text does not match' }, { status: 400 })
  }

  const admin = createAdminClient()

  const { data: membership } = await admin
    .from('fund_members')
    .select('fund_id, role')
    .eq('user_id', user.id)
    .maybeSingle()

  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 404 })

  if (membership.role !== 'admin') {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }

  const fundId = membership.fund_id

  // Delete in dependency order
  await admin.from('parsing_reviews').delete().eq('fund_id', fundId)
  await admin.from('metric_values').delete().eq('fund_id', fundId)
  await admin.from('metrics').delete().eq('fund_id', fundId)
  await admin.from('inbound_emails').delete().eq('fund_id', fundId)
  await admin.from('companies').delete().eq('fund_id', fundId)
  await admin.from('authorized_senders').delete().eq('fund_id', fundId)
  await admin.from('fund_join_requests').delete().eq('fund_id', fundId)
  await admin.from('fund_settings').delete().eq('fund_id', fundId)
  await admin.from('fund_members').delete().eq('fund_id', fundId)
  await admin.from('funds').delete().eq('id', fundId)

  return NextResponse.json({ ok: true })
}
