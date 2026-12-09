// Handlers for the fund-setup agent tools (lib/agent/setup-tools-manifest.ts). Admin only, by the
// registry: both tools are gated on the `admin` domain before they run.

import type { AgentToolHandler } from '@/lib/accounting/agent-tools'
import { computeSetupProgress, loadSetupFacts, type StepKey } from '@/lib/onboarding/progress'
import { applySetupPlan, parseSetupPlan } from '@/lib/onboarding/setup-plan'
import { productsFromVisibility, parseOnboardingRecord } from '@/lib/onboarding/wizard'
import { ACCESS_PRESETS } from '@/lib/access/presets'
import { siteOrigin } from '@/lib/site-links'
import { aiStatus, hasAnyAIKey } from '@/lib/ai/capabilities'
import { fundModelStatus } from '@/lib/ai/model-status'
import { credentialSources } from '@/lib/credentials/env'
import { applyConnectionUpdate, connectionSettingsOf, parseConnectionUpdate } from '@/lib/onboarding/connection-settings'
import { validateBaseUrlResolved } from '@/lib/validate-url'
import { parseSkipChange, saveChecklistSkips } from '@/lib/onboarding/checklist-skips'
import { parseFeatureAccess, saveFeatureAccess, visibilityOf } from '@/lib/onboarding/feature-access'

/** How each checklist step is done from chat, where a tool does it. The rest link to the web page. */
export const STEP_TOOLS: Partial<Record<StepKey, string>> = {
  products: 'setup_fund',
  entity: 'setup_fund',
  senders: 'setup_fund',
  lps: 'add_partner',
  investments: 'record_investment',
  open_books: 'post_ledger_text',
  first_close: 'close_period',
  forecast: 'forecast_create_plan',
}

/** Steps that need a secret or a third-party account: the secret goes in the environment or Settings, never a chat. */
const WEB_ONLY: Partial<Record<StepKey, string>> = {
  ai_key: 'To run with no server key, record that with setup_fund { aiMode: "assistant" }: you then do the AI work in chat (see ai.worksWithoutKey). A server key is a secret: have the person add ANTHROPIC_API_KEY (or OPENAI_API_KEY / OPENROUTER_API_KEY) to the deployment\'s .env or host environment and redeploy, or save it in Settings; never in a chat. environment_status shows which are set.',
  inbound_email: 'Inbound email needs a Postmark or Resend account and a webhook. Choose the provider and its address or domain with update_fund_connections; for Resend, a full-access key goes in RESEND_API_KEY and the webhook signing secret in RESEND_WEBHOOK_SECRET in the environment (environment_status).',
}

export const SETUP_HANDLERS: Record<string, AgentToolHandler> = {
  setup_status: async ({ admin, fundId, access, origin }) => {
    const db = admin as any
    const base = (origin ?? siteOrigin()).replace(/\/$/, '')
    const [facts, { data: fund }, { data: settings }, { data: members }] = await Promise.all([
      loadSetupFacts(admin, fundId, access),
      db.from('funds').select('name').eq('id', fundId).maybeSingle(),
      db.from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle(),
      db.from('fund_members').select('user_id, role, all_entities, access_expires_at').eq('fund_id', fundId),
    ])
    const progress = computeSetupProgress(facts)
    // The provider in use, its chosen model and anything wrong with it. There is no default model,
    // so `problem.kind: 'not_chosen'` means AI features stop until update_fund_connections sets one;
    // `choices` lists the key's newest models to offer the person.
    const model = await fundModelStatus(admin, fundId, settings, { live: true })
    const memberRows = (members ?? []) as { role: string; access_expires_at?: string | null }[]
    return {
      fund: fund?.name ?? null,
      products: productsFromVisibility(settings?.feature_visibility ?? null),
      // Who may open each feature: everyone (members subject to their grants), admin (admins only)
      // or off. setup_fund's featureAccess moves one between everyone and admin.
      featureAccess: visibilityOf(settings?.feature_visibility ?? null),
      agentAccess: !!settings?.agent_api_enabled,
      // Extracted KPIs far from the previous period go to Review beside the saved value.
      unusualValueChecks: settings?.unusual_value_checks !== false,
      companyNewsEnabled: !!settings?.company_news_enabled,
      ai: { ...aiStatus(hasAnyAIKey(settings), settings?.ai_mode), model },
      finished: !!parseOnboardingRecord(settings?.onboarding)?.completed_at,
      team: {
        admins: memberRows.filter(m => m.role === 'admin').length,
        members: memberRows.filter(m => m.role === 'member').length,
        withEndDate: memberRows.filter(m => m.access_expires_at).length,
      },
      entities: facts.vehicles.map(v => ({ name: v.name, kind: v.kind })),
      checklist: {
        done: progress.done,
        total: progress.total,
        skipped: progress.skipped,
        complete: progress.complete,
        steps: progress.sections.flatMap(s => s.steps.map(st => ({
          section: s.title,
          step: st.key,
          title: st.title,
          status: st.status,
          ...(st.detail ? { detail: st.detail } : {}),
          ...(st.blockedBy ? { needs: st.blockedBy } : {}),
          ...(st.skipped ? { skipped: true } : {}),
          ...(STEP_TOOLS[st.key] ? { tool: STEP_TOOLS[st.key] } : {}),
          ...(WEB_ONLY[st.key] ? { note: WEB_ONLY[st.key] } : {}),
          url: `${base}${st.href}`,
        }))),
      },
      presets: ACCESS_PRESETS.map(p => ({ key: p.key, label: p.label, description: p.description })),
    }
  },

  environment_status: async ({ admin, fundId, origin }) => {
    const { data: settings } = await (admin as any).from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle()
    const credentials = credentialSources(settings)
    const base = (origin ?? siteOrigin()).replace(/\/$/, '')
    return {
      credentials,
      missing: credentials.filter(c => !c.source).map(c => c.variables[0]),
      connections: connectionSettingsOf(settings),
      // The mailboxes gmail and outlook send from. Connecting one is a sign-in an admin does in the
      // browser (the link), never something done from chat.
      mailboxes: {
        gmail: { connected: !!settings?.google_refresh_token_encrypted, connectUrl: `${base}/settings` },
        outlook: {
          connected: !!settings?.microsoft_refresh_token_encrypted,
          account: settings?.microsoft_account_email ?? null,
          sendAs: settings?.outlook_send_as ?? null,
          connectUrl: `${base}/settings`,
        },
      },
      note: 'A key saved in Settings wins over the environment. Environment variables apply to every fund on this deployment ' +
        'and take effect after a redeploy (or restart, self-hosted). Never ask the person to paste a key into the chat.',
    }
  },

  update_fund_connections: async ({ admin, fundId, userId }, input) => {
    const parsed = await parseConnectionUpdate(input, validateBaseUrlResolved)
    if ('error' in parsed) throw new Error(parsed.error)
    const result = await applyConnectionUpdate(admin, { fundId, userId: userId ?? null }, parsed.updates)
    // Say so when the provider in use is left with no model (there is no default to fall back on).
    const { data: settings } = await (admin as any).from('fund_settings').select('*').eq('fund_id', fundId).maybeSingle()
    const model = await fundModelStatus(admin, fundId, settings)
    return model?.problem ? { ...(result as object), modelWarning: model.problem.message } : result
  },

  setup_fund: async ({ admin, fundId, userId }, input) => {
    if (!userId) throw new Error('setup_fund needs a person behind the credential.')
    const { skipSteps, unskipSteps, featureAccess, unusualValueChecks, companyNewsEnabled, ...rest } = (input ?? {}) as Record<string, unknown>
    if (unusualValueChecks !== undefined && typeof unusualValueChecks !== 'boolean') throw new Error('unusualValueChecks must be true or false.')
    if (companyNewsEnabled !== undefined && typeof companyNewsEnabled !== 'boolean') throw new Error('companyNewsEnabled must be true or false.')
    const wantsSkips = skipSteps !== undefined || unskipSteps !== undefined
    // Validate everything before writing anything, so a bad step key does not leave half a plan applied.
    const change = wantsSkips ? parseSkipChange({ skip: skipSteps, unskip: unskipSteps }) : null
    if (change && 'error' in change) throw new Error(change.error)
    const access = featureAccess !== undefined ? parseFeatureAccess(featureAccess) : null
    if (access && 'error' in access) throw new Error(access.error)
    const plan = parseSetupPlan(rest)
    if ('error' in plan) throw new Error(plan.error)

    const hasPlan = Object.keys(rest).length > 0
    const result = hasPlan || (!wantsSkips && !access && unusualValueChecks === undefined && companyNewsEnabled === undefined) ? await applySetupPlan(admin, { fundId, actorId: userId }, plan) : null
    let out: Record<string, unknown> = { ...(result ?? {}) }
    // After the plan, so products it turns on can be narrowed to admins in the same call.
    if (access) {
      const saved = await saveFeatureAccess(admin, fundId, access)
      const warnings = [...(((out.warnings as string[] | undefined) ?? [])), ...saved.warnings]
      out = { ...out, featureAccess: saved.featureAccess, ...(warnings.length ? { warnings } : {}) }
    }
    if (typeof unusualValueChecks === 'boolean') {
      const { error } = await (admin as any).from('fund_settings').update({ unusual_value_checks: unusualValueChecks }).eq('fund_id', fundId)
      if (error) throw new Error('Could not save unusualValueChecks.')
      out = { ...out, unusualValueChecks }
    }
    if (typeof companyNewsEnabled === 'boolean') {
      const { error } = await (admin as any).from('fund_settings').update({ company_news_enabled: companyNewsEnabled }).eq('fund_id', fundId)
      if (error) throw new Error(`Company news could not be switched: ${error.message}`)
      out = { ...out, companyNewsEnabled }
    }
    if (change) {
      const saved = await saveChecklistSkips(admin, fundId, change)
      if (!saved.ok) throw new Error(saved.error)
      out = { ...out, checklistSkipped: saved.skipped }
    }
    return out
  },
}
