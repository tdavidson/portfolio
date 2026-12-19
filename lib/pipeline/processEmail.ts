import { createAdminClient } from '@/lib/supabase/admin'
import { kickCron } from '@/lib/cron/kick'
import { envCredential, hasCredential } from '@/lib/credentials/env'
import {
  extractAttachmentText,
  type ExtractionResult,
} from '@/lib/parsing/extractAttachmentText'
import { identifyCompany, type CompanyRef } from '@/lib/claude/identifyCompany'
import {
  extractMetrics,
  type MetricDef,
  type ExtractMetricsResult,
} from '@/lib/claude/extractMetrics'
import { getFeatureProvider } from '@/lib/ai/feature-provider'
import { AWAITING_ASSISTANT, fundHasAIKey } from '@/lib/ai/keyless'
import { decryptApiKey, decrypt } from '@/lib/crypto'
import { getAccessToken as getGoogleAccessToken, findOrCreateFolder as findOrCreateGoogleFolder, uploadFile as uploadGoogleFile } from '@/lib/google/drive'
import { getGoogleCredentials } from '@/lib/google/credentials'
import { extractInteraction } from '@/lib/claude/extractInteraction'
import { classifyEmail, detectForward, type SenderFlags, type AttachmentDescriptor } from '@/lib/pipeline/classifyEmail'
import { isAuthorizedSender } from '@/lib/pipeline/isAuthorizedSender'
import { loadActiveDiligenceDeals, matchDiligenceDeal } from '@/lib/pipeline/matchDiligenceDeal'
import {
  captureCompanyUpdate,
  removeCompanyUpdate,
  updateCompanyUpdatePeriod,
} from '@/lib/company-updates/capture'
import type { ContentBlock } from '@/lib/ai/types'
import type { Json, IssueType, ProcessingStatus, ValueType } from '@/lib/types/database'
import { findUnusualValue, periodKey } from '@/lib/pipeline/unusual-value'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { scopeCompanyRows, visibleVehicleIds } from '@/lib/access/scope'
import { DEFAULT_FEATURE_VISIBILITY, type FeatureVisibilityMap } from '@/lib/types/features'
import { requireModel } from '@/lib/ai/model-choice'

type Supabase = ReturnType<typeof createAdminClient>

// ---------------------------------------------------------------------------
// Postmark inbound payload shape (fields we use)
// ---------------------------------------------------------------------------

export interface PostmarkPayload {
  From: string
  FromFull?: { Email: string; Name: string }
  To: string
  OriginalRecipient?: string
  Date?: string
  Subject?: string
  TextBody?: string
  HtmlBody?: string
  MessageID?: string
  /** The message's headers, topmost first. */
  Headers?: Array<{ Name: string; Value: string }>
  Attachments?: Array<{
    Name: string
    ContentType: string
    Content?: string
    ContentLength: number
    StoragePath?: string
    ContentError?: string
  }>
}

// ---------------------------------------------------------------------------
// Main pipeline — runs steps 4-8 for a given email record
// ---------------------------------------------------------------------------

export async function runPipeline(
  supabase: Supabase,
  emailId: string,
  fundId: string,
  payload: PostmarkPayload,
  fundMember?: { userId: string } | null,
  options?: { forcedRoute?: 'reporting' | 'interactions' },
): Promise<void> {
  const warnings: string[] = []

  // Step 4: Extract text from email body and attachments
  const extracted = await extractAttachmentText(payload)

  // Step 4.2: A receipt a member sent in (lib/pipeline/processReceipt.ts). Decided before the
  // classifier and whatever deal intake is set to: a receipt is a member's own paperwork, and none
  // of the portfolio destinations below is the right home for it.
  if (!options?.forcedRoute) {
    const { looksLikeReceipt, receiptSignal, processReceiptEmail } = await import('@/lib/pipeline/processReceipt')
    if (looksLikeReceipt(receiptSignal(payload, extracted.emailBody, !!fundMember))) {
      await removeCompanyUpdate(supabase, { emailId, fundId })
      await supabase.from('inbound_emails').update({ routed_to: 'receipts' } as any).eq('id', emailId)
      const res = await processReceiptEmail(supabase as any, {
        emailId, fundId, payload, emailBody: extracted.emailBody, userId: fundMember?.userId ?? null,
      })
      await finalizeEmail(supabase, emailId, {
        status: res.stored > 0 ? 'success' : 'failed',
        warnings: res.warnings,
      })
      return
    }
  }

  // Step 4.5: Routing classifier. Settings determine whether the result is
  // acted on (active routing) or merely recorded (shadow mode — when
  // deal_intake_enabled is false). A classifier failure must never break the
  // existing reporting/interactions pipeline; on error we fall through.
  let routingDecision: RoutingDecision = options?.forcedRoute ?? 'shadow'
  let classification: ClassificationResultStored | null = null
  if (!options?.forcedRoute) {
    const dealsSettings = await loadDealsSettings(supabase, fundId)
    try {
      // Classifier runs on the deal_classify feature model (defaults to a fast
      // model; honors a per-feature override and the legacy routing_model field).
      const cls = await getFeatureProvider(supabase, fundId, 'deal_classify')
      classification = await classifyAndStore(
        supabase, emailId, fundId, payload, extracted.emailBody, fundMember,
        cls.provider, cls.providerType, cls.model, null
      )
      if (classification) {
        routingDecision = decideRoute(classification, dealsSettings)
      }
    } catch (err) {
      console.error('[pipeline] Classifier failed (non-blocking):', err)
    }
  }

  const isPortfolioReporting = routingDecision === 'shadow' || routingDecision === 'reporting'
  if (!isPortfolioReporting) {
    // Company Updates is a projection of the reporting mailbox. A reroute must remove the parent
    // row so artifact and chunk cascades cannot leave stale searchable content behind.
    await removeCompanyUpdate(supabase, { emailId, fundId })
  }

  // Branch on classifier decision when intake is enabled.
  if (routingDecision === 'deals') {
    try {
      const { processDeal } = await import('@/lib/pipeline/processDeal')
      const da = await getFeatureProvider(supabase, fundId, 'deal_analysis')
      await processDeal({ supabase, emailId, fundId, payload, extracted, provider: da.provider, providerType: da.providerType, model: da.model, ownerUserId: fundMember?.userId ?? null })
      await supabase.from('inbound_emails').update({ routed_to: 'deals' }).eq('id', emailId)
      await finalizeEmail(supabase, emailId, { status: 'success' })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      console.error('[pipeline] processDeal failed:', err)
      await finalizeEmail(supabase, emailId, { status: 'failed', warnings: [msg] })
    }
    return
  }

  // Diligence: the email is about a company already under diligence. We do NOT
  // copy it into the shared data room here. An inbound mailbox is a firehose,
  // and a wrong match would hand the memo agent a stranger's attachment as
  // evidence. Instead we park it as a proposal and let a human accept it —
  // choosing the deal and which attachments to take. See
  // /api/emails/[id]/accept-to-diligence.
  if (routingDecision === 'diligence' && classification?.diligence_deal_id) {
    await supabase
      .from('inbound_emails')
      .update({
        routed_to: 'diligence',
        diligence_deal_id: classification.diligence_deal_id,
        diligence_intake_status: 'pending',
      } as any)
      .eq('id', emailId)

    await createReview(supabase, {
      fund_id: fundId,
      email_id: emailId,
      issue_type: 'diligence_intake_pending',
      context_snippet:
        `Matched to a deal in diligence (${classification.diligence_match_basis ?? 'classifier'}, ` +
        `confidence ${classification.confidence.toFixed(2)}). ${classification.reasoning} ` +
        `Add it to the deal's data room, or process it as portfolio reporting if the company is no longer in diligence.`,
    })

    await finalizeEmail(supabase, emailId, { status: 'needs_review' })
    return
  }

  if (routingDecision === 'audit') {
    await supabase.from('inbound_emails').update({ routed_to: 'audit' }).eq('id', emailId)
    await finalizeEmail(supabase, emailId, { status: 'not_processed' })
    return
  }

  if (routingDecision === 'review') {
    await createReview(supabase, {
      fund_id: fundId,
      email_id: emailId,
      issue_type: 'routing_low_confidence',
      context_snippet: classification
        ? `Classifier: ${classification.label} @ ${classification.confidence.toFixed(2)} (secondary: ${classification.secondary_label ?? 'none'}). ${classification.reasoning}`
        : '',
    })
    await supabase.from('inbound_emails').update({ routed_to: 'review' }).eq('id', emailId)
    await finalizeEmail(supabase, emailId, { status: 'needs_review' })
    return
  }

  // Shadow mode OR explicit reporting/interactions decision → existing flow.
  // Persist routed_to so /emails UI can show the active destination.
  const fallbackRouted = routingDecision === 'shadow' ? 'reporting' : routingDecision
  const { error: routeUpdateError } = await supabase
    .from('inbound_emails')
    .update({ routed_to: fallbackRouted })
    .eq('id', emailId)
    .eq('fund_id', fundId)
  if (routeUpdateError) throw new Error(`Could not persist email route: ${routeUpdateError.message}`)

  // No server key: nothing can read it now, so it is saved and left `pending` for the person's own
  // assistant (inbox_waiting / inbox_read / inbox_done) rather than failed (lib/ai/keyless.ts).
  if (!(await fundHasAIKey(supabase as any, fundId))) {
    await finalizeEmail(supabase, emailId, { status: 'pending', warnings: [AWAITING_ASSISTANT] })
    return
  }

  // Inbound analysis / portfolio tracking runs on the 'portfolio' feature model
  // (company identification, metric extraction, interaction extraction).
  const { provider, model, providerType } = await getFeatureProvider(supabase, fundId, 'portfolio')

  // Step 5: Identify the company (skip if already assigned, e.g. from manual assignment)
  const { data: existingEmail } = await supabase
    .from('inbound_emails')
    .select('company_id')
    .eq('id', emailId)
    .single()

  const companies = await companiesForSender(supabase, fundId, fundMember)
  let companyId: string | null = (existingEmail as any)?.company_id ?? null
  let companyName = ''

  let companyIdentified = true

  if (companyId) {
    // Company already assigned (by a person, on reprocess) — skip identification. Its name comes from
    // the whole fund: the forwarder's scope limits what the model may pick, not what a person assigned.
    companyName = companies.find(c => c.id === companyId)?.name
      ?? (await getCompanies(supabase, fundId)).find(c => c.id === companyId)?.name ?? ''
  } else {
    const identification = await identifyCompany(
      payload.Subject ?? '',
      extracted.emailBody,
      companies,
      provider,
      providerType,
      model,
      { admin: supabase, fundId }
    )

    // A forwarder sees only their companies, so the model may call an existing company of another
    // entity "new". Proposing to create it would invite a duplicate: file it as unidentified instead,
    // for an admin to assign.
    const knownElsewhere = !!identification.new_company_name && !!fundMember
      && companyNamed(await getCompanies(supabase, fundId), identification.new_company_name)
    if (knownElsewhere) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        issue_type: 'company_not_identified',
        context_snippet: 'Forwarded by a member whose entities do not hold the company this email is about.',
      })
      companyIdentified = false
    } else if (identification.new_company_name) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        issue_type: 'new_company_detected',
        extracted_value: identification.new_company_name,
        context_snippet: identification.reasoning,
      })
      companyIdentified = false
    } else if (!acceptedCompanyId(companies, identification.company_id)) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        issue_type: 'company_not_identified',
        context_snippet: identification.reasoning,
      })
      companyIdentified = false
    } else {
      companyId = identification.company_id
      companyName = companies.find(c => c.id === companyId)?.name ?? ''

      await supabase
        .from('inbound_emails')
        .update({ company_id: companyId })
        .eq('id', emailId)
    }
  }

  // If company wasn't identified, finalize early but still try interaction extraction for fund members
  if (!companyIdentified) {
    await finalizeEmail(supabase, emailId, { status: 'needs_review' })
    if (fundMember) {
      try {
        await maybeExtractInteraction(supabase, fundId, emailId, companyId, fundMember.userId, payload, extracted.emailBody, provider, providerType, model)
      } catch (err) {
        console.error('[pipeline] Interaction extraction failed (non-blocking):', err)
      }
    }
    return
  }

  // Capture primary evidence before the configured-metric branch. This deliberately runs for
  // identified reporting emails even when the company has no metrics configured.
  if (isPortfolioReporting) {
    const captured = await captureCompanyUpdate(supabase, {
      emailId,
      fundId,
      companyId: companyId!,
      payload,
    })
    if (captured?.artifacts?.some(a => a.ocrStatus === 'pending')) await kickCron('company-updates-ocr')
  }

  // A FUND HOLDING's mail is a manager's: a capital account statement, a call notice, a distribution
  // notice. Read it into register proposals for a person to approve (lib/portfolio/fof-email.ts).
  // Nothing is written to the register here, and the metric pipeline below still runs.
  let fundReviews = 0
  if (isPortfolioReporting) {
    try {
      const { data: holdingRow } = await supabase.from('companies').select('holding_type').eq('id', companyId!).maybeSingle()
      if ((holdingRow as { holding_type?: string } | null)?.holding_type === 'fund' && await fundRegisterEnabled(supabase, fundId)) {
        const { proposeFundReviews } = await import('@/lib/portfolio/fof-email')
        // A forwarder's entities bound which entity can be inferred; outside mail is the fund's.
        const access = fundMember
          ? (await loadEntityScopeForUser(supabase as any, fundMember.userId))?.access ?? { vehicles: { all: false, ids: [] } }
          : { vehicles: { all: true, ids: [] } }
        const proposed = await proposeFundReviews(supabase as any, {
          fundId, emailId, companyId: companyId!, access, ai: { provider, model },
          content: managerDocumentContent(extracted, payload), fallbackDate: emailDate(payload),
        })
        fundReviews = proposed.written
        warnings.push(...proposed.warnings)
      }
    } catch (err) {
      warnings.push(`The manager document could not be read: ${err instanceof Error ? err.message : 'unknown error'}`)
    }
  }

  // Step 6: Extract metrics
  const metrics = await getMetrics(supabase, companyId!)

  if (metrics.length === 0) {
    // Still save to file storage even when no metrics are defined
    try {
      await Promise.race([
        saveToFileStorage(supabase, fundId, companyName, payload),
        new Promise((_, reject) => setTimeout(() => reject(new Error('File storage save timed out after 15s')), 15_000)),
      ])
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      console.error('[pipeline] File storage save failed (non-blocking):', msg)
      warnings.push(describeStorageError(msg))
    }
    // The email was identified and filed successfully even if this company has no configured
    // metrics yet. "Skipped" is a human decision; lack of metric definitions is not a failure to
    // process and should not hide the email from the company's reporting history.
    await finalizeEmail(supabase, emailId, { status: fundReviews > 0 ? 'needs_review' : 'success', metricsExtracted: 0, warnings })
    if (fundMember) {
      try {
        await maybeExtractInteraction(supabase, fundId, emailId, companyId, fundMember.userId, payload, extracted.emailBody, provider, providerType, model)
      } catch (err) {
        console.error('[pipeline] Interaction extraction failed (non-blocking):', err)
      }
    }
    return
  }

  const combinedText = buildCombinedText(extracted, payload)

  const pdfBase64s = extracted.attachments
    .filter(a => !a.skipped && a.base64Content && isPdf(a.contentType))
    .map(a => a.base64Content!)

  const images = extracted.attachments
    .filter(a => !a.skipped && a.base64Content && isImage(a.contentType))
    .map(a => ({ data: a.base64Content!, mediaType: a.contentType }))

  const metricsResult = await extractMetrics(
    companyName,
    combinedText,
    metrics,
    pdfBase64s,
    images,
    provider,
    providerType,
    model,
    { admin: supabase, fundId }
  )

  if (isPortfolioReporting) {
    await updateCompanyUpdatePeriod(supabase, {
      emailId,
      fundId,
      period: metricsResult.reporting_period,
    })
  }

  // Store the raw Claude response
  await supabase
    .from('inbound_emails')
    .update({ claude_response: metricsResult as unknown as Json })
    .eq('id', emailId)

  // Step 7: Write results
  const { reviewCount, writtenCount } = await writeResults(
    supabase,
    emailId,
    fundId,
    companyId!,
    metricsResult,
    metrics
  )

  // Step 8-9: Save to file storage then finalize
  try {
    await Promise.race([
      saveToFileStorage(supabase, fundId, companyName, payload),
      new Promise((_, reject) => setTimeout(() => reject(new Error('File storage save timed out after 15s')), 15_000)),
    ])
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown error'
    console.error('[pipeline] File storage save failed (non-blocking):', msg)
    warnings.push(describeStorageError(msg))
  }

  const status: ProcessingStatus = reviewCount + fundReviews > 0 ? 'needs_review' : writtenCount > 0 ? 'success' : 'not_processed'
  await finalizeEmail(supabase, emailId, { status, metricsExtracted: writtenCount, warnings })

  // Step 10: Extract interaction (fund member emails only)
  if (fundMember) {
    try {
      await maybeExtractInteraction(supabase, fundId, emailId, companyId, fundMember.userId, payload, extracted.emailBody, provider, providerType, model)
    } catch (err) {
      console.error('[pipeline] Interaction extraction failed (non-blocking):', err)
    }
  }
}

// ---------------------------------------------------------------------------
// Result writer (Step 7)
// ---------------------------------------------------------------------------

export async function writeResults(
  supabase: Supabase,
  emailId: string,
  fundId: string,
  companyId: string,
  result: ExtractMetricsResult,
  metricDefs: MetricDef[]
): Promise<{ reviewCount: number; writtenCount: number }> {
  let reviewCount = 0
  let writtenCount = 0

  const { reporting_period, metrics, unextracted_metrics } = result

  // If the period itself is low-confidence, flag everything and write nothing
  if (reporting_period.confidence === 'low') {
    for (const m of metrics) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        metric_id: m.metric_id,
        company_id: companyId,
        issue_type: 'ambiguous_period',
        extracted_value: String(m.value),
        context_snippet: `Period label: "${reporting_period.label}" (low confidence)`,
      })
      reviewCount++
    }
    for (const m of unextracted_metrics) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        metric_id: m.metric_id,
        company_id: companyId,
        issue_type: 'metric_not_found',
        context_snippet: m.reason,
      })
      reviewCount++
    }
    return { reviewCount, writtenCount }
  }

  // Unusual-value checks (on unless the fund turned them off; a missing column reads as on).
  const { data: reviewSettings } = await (supabase as any)
    .from('fund_settings')
    .select('unusual_value_checks')
    .eq('fund_id', fundId)
    .maybeSingle()
  const unusualChecks = (reviewSettings as { unusual_value_checks?: boolean | null } | null)?.unusual_value_checks !== false

  // Write extracted metrics
  for (const m of metrics) {
    const def = metricDefs.find(d => d.id === m.metric_id)
    if (!def) continue

    const isDuplicate = await checkDuplicatePeriod(supabase, m.metric_id, reporting_period)
    if (isDuplicate) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        metric_id: m.metric_id,
        company_id: companyId,
        issue_type: 'duplicate_period',
        extracted_value: String(m.value),
        context_snippet: `Period: ${reporting_period.label}`,
      })
      reviewCount++
      continue
    }

    const valueFields = parseValue(m.value, def.value_type)

    const { error } = await supabase.from('metric_values').insert({
      metric_id: m.metric_id,
      company_id: companyId,
      fund_id: fundId,
      period_label: reporting_period.label,
      period_year: reporting_period.year,
      period_quarter: reporting_period.quarter ?? null,
      period_month: reporting_period.month ?? null,
      confidence: m.confidence,
      source_email_id: emailId,
      notes: m.notes,
      is_manually_entered: false,
      ...valueFields,
    })

    if (error) {
      // Unique constraint violation = duplicate period, skip silently
      if (error.code === '23505') {
        console.log(`[pipeline] Skipped duplicate metric_value for ${m.metric_id} period ${reporting_period.label}`)
        continue
      }
      console.error(`[pipeline] Failed to insert metric_value for ${m.metric_id}:`, error)
      continue
    }

    writtenCount++

    const unusual = unusualChecks && def.value_type !== 'text' && valueFields.value_number != null
      ? findUnusualValue(
          def.value_type as ValueType,
          valueFields.value_number,
          await previousMetricValue(supabase, m.metric_id, companyId, reporting_period),
        )
      : null

    if (unusual) {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        metric_id: m.metric_id,
        company_id: companyId,
        issue_type: 'unusual_value',
        extracted_value: String(m.value),
        context_snippet: m.notes ? `${unusual.reason} ${m.notes}` : unusual.reason,
        payload: { check: unusual.check },
      })
      reviewCount++
    } else if (m.confidence === 'low') {
      await createReview(supabase, {
        fund_id: fundId,
        email_id: emailId,
        metric_id: m.metric_id,
        company_id: companyId,
        issue_type: 'low_confidence',
        extracted_value: String(m.value),
        context_snippet: m.notes,
      })
      reviewCount++
    }
  }

  // Flag unextracted metrics
  for (const m of unextracted_metrics) {
    await createReview(supabase, {
      fund_id: fundId,
      email_id: emailId,
      metric_id: m.metric_id,
      company_id: companyId,
      issue_type: 'metric_not_found',
      context_snippet: m.reason,
    })
    reviewCount++
  }

  return { reviewCount, writtenCount }
}

// ---------------------------------------------------------------------------
// Database helpers
// ---------------------------------------------------------------------------

export async function getClaudeApiKey(supabase: Supabase, fundId: string): Promise<string> {
  const { data, error } = await supabase
    .from('fund_settings')
    .select('claude_api_key_encrypted, encryption_key_encrypted')
    .eq('fund_id', fundId)
    .single()

  if (error || !data?.claude_api_key_encrypted || !data?.encryption_key_encrypted) {
    // None saved in Settings: the deployment's environment, if it sets one (lib/credentials/env.ts).
    const fromEnv = envCredential('anthropic')
    if (fromEnv) return fromEnv
    throw new Error(`Claude API key not configured for fund ${fundId}`)
  }

  return decryptApiKey(data.claude_api_key_encrypted, data.encryption_key_encrypted)
}

export async function getClaudeModel(supabase: Supabase, fundId: string): Promise<string> {
  const { data } = await supabase
    .from('fund_settings')
    .select('claude_model')
    .eq('fund_id', fundId)
    .single()

  return requireModel('anthropic', data?.claude_model)
}

export async function getOpenAIApiKey(supabase: Supabase, fundId: string): Promise<string> {
  const { data, error } = await supabase
    .from('fund_settings')
    .select('openai_api_key_encrypted, encryption_key_encrypted')
    .eq('fund_id', fundId)
    .single()

  if (error || !data?.openai_api_key_encrypted || !data?.encryption_key_encrypted) {
    // None saved in Settings: the deployment's environment, if it sets one (lib/credentials/env.ts).
    const fromEnv = envCredential('openai')
    if (fromEnv) return fromEnv
    throw new Error(`OpenAI API key not configured for fund ${fundId}`)
  }

  return decryptApiKey(data.openai_api_key_encrypted, data.encryption_key_encrypted)
}

export async function getOpenAIModel(supabase: Supabase, fundId: string): Promise<string> {
  const { data } = await supabase
    .from('fund_settings')
    .select('openai_model')
    .eq('fund_id', fundId)
    .single()

  return requireModel('openai', data?.openai_model)
}

export async function getDefaultAIProvider(supabase: Supabase, fundId: string): Promise<'anthropic' | 'openai' | 'openrouter'> {
  const { data } = await (supabase as any)
    .from('fund_settings')
    .select('default_ai_provider, claude_api_key_encrypted, openai_api_key_encrypted, openrouter_api_key_encrypted')
    .eq('fund_id', fundId)
    .single()

  return defaultAIProviderFrom(data)
}

/** The provider a fund's settings row resolves to. Pure, so status checks can share it. */
export function defaultAIProviderFrom(data: Record<string, any> | null | undefined): 'anthropic' | 'openai' | 'openrouter' {
  const provider = data?.default_ai_provider
  // A fund still set to the removed 'gemini' provider falls through to the Claude default.
  if (provider === 'openai' || provider === 'openrouter') return provider
  if (provider === 'anthropic') return 'anthropic'
  // Nobody chose: the first provider with a key, saved or from the environment, so a deployment
  // that sets only OPENAI_API_KEY in its .env works without a visit to Settings.
  for (const p of ['anthropic', 'openai', 'openrouter'] as const) {
    if (hasCredential(data as any, p)) return p
  }
  return 'anthropic'
}

const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'

export async function getOpenRouterApiKey(supabase: Supabase, fundId: string): Promise<string> {
  const { data, error } = await (supabase as any)
    .from('fund_settings')
    .select('openrouter_api_key_encrypted, encryption_key_encrypted, openrouter_base_url')
    .eq('fund_id', fundId)
    .single()

  if (error || !data?.openrouter_api_key_encrypted || !data?.encryption_key_encrypted) {
    // None saved in Settings: the deployment's environment, if it sets one (lib/credentials/env.ts).
    // Only for the default endpoint. The base URL is a fund admin's setting, so honouring it with the
    // deployment's key would send that key to whatever host the admin names.
    const fromEnv = envCredential('openrouter')
    const customBase = data?.openrouter_base_url && data.openrouter_base_url !== DEFAULT_OPENROUTER_BASE_URL
    if (fromEnv && !customBase) return fromEnv
    if (fromEnv) throw new Error('A custom OpenRouter base URL needs its own API key, saved in Settings')
    throw new Error(`OpenRouter API key not configured for fund ${fundId}`)
  }

  return decryptApiKey(data.openrouter_api_key_encrypted, data.encryption_key_encrypted)
}

export async function getOpenRouterConfig(supabase: Supabase, fundId: string, modelOverride?: string): Promise<{ baseUrl: string; model: string }> {
  const { data } = await (supabase as any)
    .from('fund_settings')
    .select('openrouter_base_url, openrouter_model')
    .eq('fund_id', fundId)
    .single()

  return {
    baseUrl: data?.openrouter_base_url || DEFAULT_OPENROUTER_BASE_URL,
    model: modelOverride || requireModel('openrouter', data?.openrouter_model),
  }
}

/**
 * Everything an inbound update can be ABOUT — including underlying funds.
 *
 * This used to exclude `holding_type <> 'company'` on the grounds that "fund holdings have their
 * own surfaces". Those surfaces were a fund-of-funds report and a quarter-wide close sheet, both
 * now gone: a manager's quarterly letter is an update about one investment, the same shape as a
 * portfolio company's update, and it belongs on that holding. Excluding fund holdings here is what
 * made a forwarded LP letter match nothing and vanish.
 */
export async function getCompanies(supabase: Supabase, fundId: string): Promise<CompanyRef[]> {
  const { data } = await supabase
    .from('companies')
    .select('id, name, aliases')
    .eq('fund_id', fundId)
    .eq('status', 'active')

  return data ?? []
}

/**
 * The companies an inbound email may be attached to. Forwarded by a fund member: only the companies
 * of that member's entities — otherwise forwarding would let them write updates and metrics onto a
 * company they cannot see. Sent by anyone else (a founder writing to the fund's inbox): every
 * company, since the inbox is the fund's, and the email is visible only to members who can see the
 * company it lands on.
 */
export async function companiesForSender(
  supabase: Supabase,
  fundId: string,
  fundMember: { userId: string } | null | undefined,
): Promise<CompanyRef[]> {
  const companies = await getCompanies(supabase, fundId)
  if (!fundMember) return companies
  const scope = await loadEntityScopeForUser(supabase as any, fundMember.userId)
  if (!scope) return []
  return scopeCompanyRows(companies as any[], scope.companyIds) as CompanyRef[]
}

/**
 * The model's pick, kept only when it is one of the companies it was offered. The email text can
 * name any id, and a model can invent one; anything outside the list (for a forwarder, outside their
 * entities) is treated as unidentified.
 */
export function acceptedCompanyId(offered: CompanyRef[], id: string | null | undefined): string | null {
  return id && offered.some(c => c.id === id) ? id : null
}

/** Whether any of these companies is called `name` (or carries it as an alias), ignoring case. */
export function companyNamed(companies: CompanyRef[], name: string): boolean {
  const wanted = name.trim().toLowerCase()
  return !!wanted && companies.some(c => [c.name, ...((c.aliases as string[] | null) ?? [])]
    .some(n => !!n && n.trim().toLowerCase() === wanted))
}

export async function getMetrics(supabase: Supabase, companyId: string): Promise<MetricDef[]> {
  const { data } = await supabase
    .from('metrics')
    .select('id, name, slug, description, unit, value_type')
    .eq('company_id', companyId)
    .eq('is_active', true)
    .order('display_order')

  return (data ?? []) as MetricDef[]
}

async function checkDuplicatePeriod(
  supabase: Supabase,
  metricId: string,
  period: ExtractMetricsResult['reporting_period']
): Promise<boolean> {
  let query = supabase
    .from('metric_values')
    .select('id')
    .eq('metric_id', metricId)
    .eq('period_year', period.year)

  if (period.quarter !== null && period.quarter !== undefined) {
    query = query.eq('period_quarter', period.quarter)
  } else {
    query = query.is('period_quarter', null)
  }

  if (period.month !== null && period.month !== undefined) {
    query = query.eq('period_month', period.month)
  } else {
    query = query.is('period_month', null)
  }

  const { data } = await query.maybeSingle()
  return !!data
}

export async function createReview(
  supabase: Supabase,
  review: {
    fund_id: string
    email_id: string
    metric_id?: string
    company_id?: string
    issue_type: IssueType
    extracted_value?: string
    context_snippet?: string
    payload?: Json
  }
) {
  const { error } = await supabase.from('parsing_reviews').insert(review)
  if (error) console.error('[pipeline] Failed to create review:', error)
}

/**
 * The same metric's value for the company's most recent period before `period`, for the
 * unusual-value check. Null when there is none (or it is text).
 */
async function previousMetricValue(
  supabase: Supabase,
  metricId: string,
  companyId: string,
  period: { year: number; quarter?: number | null; month?: number | null },
): Promise<{ value: number; periodLabel: string } | null> {
  const { data } = await (supabase as any)
    .from('metric_values')
    .select('value_number, period_label, period_year, period_quarter, period_month')
    .eq('metric_id', metricId)
    .eq('company_id', companyId)
    .lte('period_year', period.year)
    .not('value_number', 'is', null)
    .order('period_year', { ascending: false })
    .limit(24)
  const key = periodKey(period)
  const rows = ((data ?? []) as { value_number: number; period_label: string; period_year: number; period_quarter: number | null; period_month: number | null }[])
    .map(r => ({ r, k: periodKey({ year: r.period_year, quarter: r.period_quarter, month: r.period_month }) }))
    .filter(x => x.k < key)
    .sort((a, b) => b.k - a.k)
  const hit = rows[0]?.r
  return hit ? { value: Number(hit.value_number), periodLabel: hit.period_label } : null
}

export async function finalizeEmail(
  supabase: Supabase,
  emailId: string,
  opts: { status: ProcessingStatus; metricsExtracted?: number; warnings?: string[] }
) {
  const update: Record<string, unknown> = {
    processing_status: opts.status,
    processing_error: opts.warnings?.length ? opts.warnings.join('; ') : null,
    metrics_extracted: opts.metricsExtracted ?? 0,
  }
  await supabase
    .from('inbound_emails')
    .update(update)
    .eq('id', emailId)
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** What the manager-document reader sees: PDFs as documents (tables survive), images, then the text. */
export function managerDocumentContent(extracted: ExtractionResult, payload: PostmarkPayload): ContentBlock[] {
  const blocks: ContentBlock[] = []
  for (const a of extracted.attachments) {
    if (a.skipped || !a.base64Content) continue
    if (isPdf(a.contentType)) blocks.push({ type: 'document', mediaType: 'application/pdf', data: a.base64Content })
    else if (isImage(a.contentType)) blocks.push({ type: 'image', mediaType: a.contentType, data: a.base64Content })
  }
  blocks.push({ type: 'text', text: buildCombinedText(extracted, payload) })
  return blocks
}

/** The email's own date (YYYY-MM-DD), for a call the document gives no date for; today when it has none. */
export function emailDate(payload: PostmarkPayload): string {
  const d = payload.Date ? new Date(payload.Date) : null
  return (d && !Number.isNaN(d.getTime()) ? d : new Date()).toISOString().slice(0, 10)
}

export function buildCombinedText(extracted: ExtractionResult, payload?: PostmarkPayload): string {
  const parts: string[] = []

  // Include email metadata so the AI has subject/sender/date context
  if (payload) {
    const metaParts: string[] = []
    if (payload.Subject) metaParts.push(`Subject: ${payload.Subject}`)
    if (payload.FromFull?.Name) metaParts.push(`From: ${payload.FromFull.Name} <${payload.FromFull.Email}>`)
    else if (payload.From) metaParts.push(`From: ${payload.From}`)
    if (payload.Date) metaParts.push(`Date: ${payload.Date}`)
    if (metaParts.length) parts.push(`[EMAIL METADATA]\n${metaParts.join('\n')}`)
  }

  parts.push(`[EMAIL BODY]\n${extracted.emailBody}`)
  for (const att of extracted.attachments) {
    if (!att.skipped && att.extractedText) {
      parts.push(`[ATTACHMENT: ${att.filename}]\n${att.extractedText}`)
    }
  }
  return parts.join('\n\n')
}

function describeStorageError(msg: string): string {
  if (msg.includes('Failed to refresh Google token') || msg.includes('invalid_grant')) {
    return 'File storage skipped: Google Drive connection expired. Reconnect in Settings > Google credentials.'
  }
  if (msg.includes('timed out')) {
    return 'File storage skipped: connection timed out. Check your storage provider in Settings.'
  }
  return `File storage skipped: ${msg}`
}

export function parseValue(
  value: number | string,
  valueType: string
): { value_number?: number; value_text?: string } {
  if (valueType === 'text') return { value_text: String(value) }
  const num =
    typeof value === 'number'
      ? value
      : parseFloat(String(value).replace(/[^0-9.-]/g, ''))
  if (isNaN(num)) return { value_text: String(value) }
  return { value_number: num }
}

function isPdf(contentType: string): boolean {
  return contentType === 'application/pdf'
}

function isImage(contentType: string): boolean {
  return contentType.startsWith('image/')
}

// ---------------------------------------------------------------------------
// Interaction extraction (Step 10 — fund member emails only)
// ---------------------------------------------------------------------------

async function maybeExtractInteraction(
  supabase: Supabase,
  fundId: string,
  emailId: string,
  companyId: string | null,
  userId: string,
  payload: PostmarkPayload,
  bodyText: string,
  provider: import('@/lib/ai/types').AIProvider,
  providerType: string,
  model: string
): Promise<void> {
  // Check feature visibility
  const { data: fSettings } = await supabase
    .from('fund_settings')
    .select('feature_visibility')
    .eq('fund_id', fundId)
    .maybeSingle()
  const fv = fSettings?.feature_visibility as Record<string, string> | null
  if (fv?.interactions === 'off') return

  const senderName = payload.FromFull?.Name || payload.From || ''
  const interaction = await extractInteraction(
    payload.Subject ?? '',
    bodyText,
    senderName,
    provider,
    providerType,
    model,
    { admin: supabase, fundId }
  )

  // Skip interaction creation for reporting emails — metrics already handled above
  if (interaction.is_reporting) return

  await supabase.from('interactions').insert({
    fund_id: fundId,
    company_id: companyId,
    email_id: emailId,
    user_id: userId,
    tags: interaction.tags,
    subject: payload.Subject ?? null,
    summary: interaction.summary,
    intro_contacts: interaction.intro_contacts as unknown as Json,
    body_preview: bodyText.slice(0, 500),
    interaction_date: new Date().toISOString(),
  })
}

// ---------------------------------------------------------------------------
// File storage integration (Step 9)
// ---------------------------------------------------------------------------

async function saveToFileStorage(
  supabase: Supabase,
  fundId: string,
  companyName: string,
  payload: PostmarkPayload
): Promise<void> {
  const { data: settings } = await supabase
    .from('fund_settings')
    .select('file_storage_provider, google_refresh_token_encrypted, encryption_key_encrypted, google_drive_folder_id')
    .eq('fund_id', fundId)
    .single()

  if (!settings?.file_storage_provider) return

  if (settings.file_storage_provider === 'google_drive') {
    await saveToGoogleDrive(supabase, fundId, companyName, payload, settings)
  }
}

async function saveToGoogleDrive(
  supabase: Supabase,
  fundId: string,
  companyName: string,
  payload: PostmarkPayload,
  settings: { google_refresh_token_encrypted: string | null; encryption_key_encrypted: string | null; google_drive_folder_id: string | null }
): Promise<void> {
  if (
    !settings.google_refresh_token_encrypted ||
    !settings.encryption_key_encrypted ||
    !settings.google_drive_folder_id
  ) {
    return
  }

  const kek = process.env.ENCRYPTION_KEY
  if (!kek) return

  const dek = decrypt(settings.encryption_key_encrypted, kek)
  const refreshToken = decrypt(settings.google_refresh_token_encrypted, dek)

  const creds = await getGoogleCredentials(supabase, fundId)
  if (!creds?.clientId || !creds?.clientSecret) return
  const accessToken = await getGoogleAccessToken(refreshToken, creds.clientId, creds.clientSecret)
  const rootFolderId = settings.google_drive_folder_id

  const companyFolderId = await findOrCreateGoogleFolder(accessToken, rootFolderId, companyName)

  const dateStr = new Date().toISOString().slice(0, 10)
  const subject = payload.Subject?.replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 60) || 'Report'
  const emailFilename = `${dateStr}_${subject}.txt`

  const emailBody = payload.TextBody || payload.HtmlBody || '(no body)'
  await uploadGoogleFile(accessToken, companyFolderId, emailFilename, emailBody, 'text/plain')

  if (payload.Attachments?.length) {
    for (const att of payload.Attachments) {
      if (!att.Content) continue
      const safeName = att.Name.replace(/[\/\\:*?"<>|]/g, '_').replace(/\.\./g, '_')
      const content = Buffer.from(att.Content, 'base64')
      await uploadGoogleFile(accessToken, companyFolderId, safeName, content, att.ContentType)
    }
  }
}

// ---------------------------------------------------------------------------
// Routing classifier (Step 4.5)
// ---------------------------------------------------------------------------

export type RoutingDecision = 'deals' | 'diligence' | 'audit' | 'review' | 'reporting' | 'interactions' | 'shadow'

export interface ClassificationResultStored {
  label: 'reporting' | 'interactions' | 'deals' | 'diligence' | 'other'
  confidence: number
  reasoning: string
  secondary_label: 'reporting' | 'interactions' | 'deals' | 'diligence' | 'other' | null
  diligence_deal_name: string | null
  /** Resolved from diligence_deal_name (or the deterministic matcher) at classify time. */
  diligence_deal_id: string | null
  diligence_match_basis: string | null
}

interface DealsSettings {
  deal_intake_enabled: boolean
  routing_confidence_threshold: number | null
  routing_model: string | null
}

async function loadDealsSettings(supabase: Supabase, fundId: string): Promise<DealsSettings> {
  const { data } = await supabase
    .from('fund_settings')
    .select('deal_intake_enabled, routing_confidence_threshold, routing_model')
    .eq('fund_id', fundId)
    .maybeSingle()
  const row = data as { deal_intake_enabled: boolean | null; routing_confidence_threshold: number | null; routing_model: string | null } | null
  return {
    deal_intake_enabled: row?.deal_intake_enabled ?? false,
    routing_confidence_threshold: row?.routing_confidence_threshold ?? null,
    routing_model: row?.routing_model ?? null,
  }
}

/**
 * Translate a classifier result + settings into a routing decision.
 *   shadow       → intake disabled; existing pipeline runs unchanged
 *   review       → confidence below threshold; queue for human resolution
 *   audit        → label 'other'; recorded but no pipeline runs
 *   deals        → run processDeal
 *   diligence    → propose the email for a diligence deal's data room (human accepts)
 *   reporting    → existing flow runs (label confirms reporting)
 *   interactions → existing flow runs (label is interactions)
 */
function decideRoute(c: ClassificationResultStored, s: DealsSettings): RoutingDecision {
  if (!s.deal_intake_enabled) return 'shadow'

  const threshold = s.routing_confidence_threshold ?? 0
  if (c.confidence < threshold) return 'review'

  if (c.label === 'other') return 'audit'
  if (c.label === 'deals') return 'deals'
  if (c.label === 'diligence') {
    // A diligence label we can't tie to an actual deal is useless — we'd have
    // nowhere to file the email. Send it to the review queue so a human can
    // pick the deal, rather than silently downgrading it to reporting.
    return c.diligence_deal_id ? 'diligence' : 'review'
  }
  return c.label // 'reporting' | 'interactions'
}

async function classifyAndStore(
  supabase: Supabase,
  emailId: string,
  fundId: string,
  payload: PostmarkPayload,
  emailBody: string,
  fundMember: { userId: string } | null | undefined,
  provider: import('@/lib/ai/types').AIProvider,
  providerType: string,
  defaultModel: string,
  routingModelOverride: string | null
): Promise<ClassificationResultStored | null> {
  const senderEmail = (payload.FromFull?.Email ?? payload.From ?? '').trim().toLowerCase()
  if (!senderEmail) return null

  const fwd = detectForward(emailBody || '')

  const [authorizedSender, knownReferrer, fwdAuthorized] = await Promise.all([
    fundMember ? Promise.resolve(false) : isAuthorizedSender(supabase, fundId, senderEmail),
    isKnownReferrer(supabase, fundId, senderEmail),
    fwd.forwarded_from_email
      ? isAuthorizedSender(supabase, fundId, fwd.forwarded_from_email)
      : Promise.resolve(false),
  ])

  const flags: SenderFlags = {
    is_fund_member: !!fundMember,
    is_authorized_sender: authorizedSender,
    is_known_referrer: knownReferrer,
    is_forward: fwd.is_forward,
    forwarded_from_email: fwd.forwarded_from_email,
    forwarded_from_is_authorized_sender: fwdAuthorized,
  }

  const attachments: AttachmentDescriptor[] = (payload.Attachments ?? []).map(a => ({
    name: a.Name,
    contentType: a.ContentType,
    sizeBytes: a.ContentLength ?? 0,
  }))

  // Deterministic deal matching runs BEFORE the model. A sender-domain hit is
  // stronger evidence than anything the classifier can infer from prose, and
  // giving the model the answer it should already reach makes the label stable.
  // A member's forward routes only to diligence in their entities; mail from outside, to any.
  const forwarderScope = fundMember ? await loadEntityScopeForUser(supabase as any, fundMember.userId) : null
  const activeDeals = await loadActiveDiligenceDeals(supabase, fundId,
    !fundMember ? null : forwarderScope ? visibleVehicleIds(forwarderScope.access) : [])
  const deterministic = matchDiligenceDeal({
    senderEmail,
    forwardedFromEmail: fwd.forwarded_from_email,
    subject: payload.Subject ?? '',
    deals: activeDeals,
  })

  const result = await classifyEmail(
    {
      subject: payload.Subject ?? '',
      body: emailBody || '',
      attachments,
      flags,
      activeDiligenceDeals: activeDeals.map(d => d.name),
      matchedDealName: deterministic?.basis === 'sender_domain' ? deterministic.deal.name : null,
    },
    provider,
    providerType,
    routingModelOverride ?? defaultModel,
    { admin: supabase, fundId }
  )

  // Resolve the label to a concrete deal. The model names a deal; we only trust
  // a name that exactly matches one we gave it (case-insensitively) — otherwise
  // a hallucinated company name would file an email against nothing. The
  // deterministic match wins when both are present.
  let dealId: string | null = null
  let basis: string | null = null
  if (deterministic) {
    dealId = deterministic.deal.id
    basis = deterministic.basis
  }
  if (!dealId && result.label === 'diligence' && result.diligence_deal_name) {
    const wanted = result.diligence_deal_name.trim().toLowerCase()
    const hit = activeDeals.find(d => d.name.trim().toLowerCase() === wanted)
    if (hit) {
      dealId = hit.id
      basis = 'classifier'
    }
  }

  const stored: ClassificationResultStored = {
    label: result.label as ClassificationResultStored['label'],
    confidence: result.confidence,
    reasoning: result.reasoning,
    secondary_label: result.secondary_label as ClassificationResultStored['secondary_label'],
    diligence_deal_name: result.diligence_deal_name,
    diligence_deal_id: dealId,
    diligence_match_basis: basis,
  }

  await supabase
    .from('inbound_emails')
    .update({
      routing_label: result.label,
      routing_confidence: result.confidence,
      routing_reasoning: result.reasoning,
      routing_secondary_label: result.secondary_label,
      // Recorded even when we don't route to diligence: the review queue uses it
      // to offer a one-click "file this under <deal>".
      diligence_deal_id: dealId,
    } as any)
    .eq('id', emailId)

  return stored
}

async function isKnownReferrer(supabase: Supabase, fundId: string, email: string): Promise<boolean> {
  const { data } = await supabase
    .from('known_referrers')
    .select('id')
    .eq('fund_id', fundId)
    .eq('email', email)
    .maybeSingle()
  return !!data
}

/**
 * Whether the fund register (the investments feature) is on for this fund. Its proposals are
 * approved on surfaces gated by that feature, so with it off or hidden nobody could act on them —
 * and the fund-level switch is a ceiling nobody clears (lib/access/effective.ts). Fund-level only:
 * the pipeline acts for the fund, not a member.
 */
async function fundRegisterEnabled(supabase: Supabase, fundId: string): Promise<boolean> {
  const { data, error } = await supabase.from('fund_settings').select('feature_visibility').eq('fund_id', fundId).maybeSingle()
  if (error) throw new Error(`the fund's settings could not be read (${error.message})`)
  const fv = (data as { feature_visibility?: Partial<FeatureVisibilityMap> | null } | null)?.feature_visibility ?? null
  const level = fv?.investments ?? DEFAULT_FEATURE_VISIBILITY.investments
  return level !== 'off' && level !== 'hidden'
}
