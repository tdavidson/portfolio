// Handlers for the ASKS tools (asks-tools-manifest.ts). Each calls the same service as the Asks
// page: lib/requests/send.ts for the data request, lib/requests/followups-service.ts for follow-ups.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { adminOnlyMessage } from '@/lib/access/admin-only'
import { testRecipientEmail, NO_TEST_RECIPIENT } from '@/lib/lp-test-email'
import { plainTextToHtml, sendDataRequest } from '@/lib/requests/send'
import { loadFollowupState, previewFollowups, saveFollowupSettings, sendFollowups } from '@/lib/requests/followups-service'
import { getOutboundConfig } from '@/lib/email'

const NEXT_AFTER_PREVIEW = 'Show the person the recipients and the email. Send only after they explicitly say yes, by calling again without preview.'

function requireAdmin(ctx: AgentToolContext, label: string): string {
  if (ctx.access.role !== 'admin') throw new Error(adminOnlyMessage(label))
  if (!ctx.userId) throw new Error('This needs a person behind the credential.')
  return ctx.userId
}

interface CompanyRow { id: string; name: string; contact_email: string[] | null }

/** Active companies with a contact email, narrowed to the ones named (by id or name). */
async function companiesFor(admin: SupabaseClient, fundId: string, refs: unknown): Promise<CompanyRow[]> {
  const { data, error } = await (admin as any).from('companies').select('id, name, contact_email')
    .eq('fund_id', fundId).eq('holding_type', 'company').eq('status', 'active').order('name')
  if (error) throw new Error(error.message)
  const all = ((data ?? []) as CompanyRow[]).filter(c => (c.contact_email ?? []).some(e => e?.trim()))
  if (refs == null || refs === 'all') return all
  if (!Array.isArray(refs)) throw new Error('companies must be "all" or a list of company ids or names.')
  const out: CompanyRow[] = []
  for (const ref of refs) {
    const needle = String(ref).trim().toLowerCase()
    const hit = all.find(c => c.id === ref || c.name.toLowerCase() === needle)
    if (!hit) throw new Error(`No active company with a contact email matches "${ref}".`)
    if (!out.includes(hit)) out.push(hit)
  }
  return out
}

async function followupCompanyIds(admin: SupabaseClient, fundId: string, refs: unknown): Promise<string[] | 'all'> {
  if (refs == null || refs === 'all') return 'all'
  if (!Array.isArray(refs)) throw new Error('companies must be "all" or a list of company ids or names.')
  const state = await loadFollowupState(admin, fundId)
  return refs.map(ref => {
    const needle = String(ref).trim().toLowerCase()
    const hit = state.companies.find(c => c.id === ref || c.name.toLowerCase() === needle)
    if (!hit) throw new Error(`No active company matches "${ref}".`)
    if (!hit.outstanding) throw new Error(`${hit.name} does not owe a response (or has no contact email), so it gets no follow-up.`)
    return hit.id
  })
}

export const ASKS_HANDLERS: Record<string, AgentToolHandler> = {
  data_request_send: async (ctx, input) => {
    const userId = requireAdmin(ctx, 'send the data request')
    const companies = await companiesFor(ctx.admin, ctx.fundId, input?.companies)
    if (companies.length === 0) throw new Error('No active company has a contact email. Add contact emails to the companies first.')
    const body = typeof input?.body === 'string' ? input.body : ''
    const recipients = companies.map(c => ({ emails: (c.contact_email ?? []).map(e => e.trim()).filter(Boolean), companyName: c.name }))

    if (input?.preview === true) {
      const config = await getOutboundConfig(ctx.admin, ctx.fundId, 'asks')
      return {
        preview: true,
        provider: config?.provider ?? null,
        ...(config ? {} : { warning: 'No asks email provider is set, so sending would fail. Choose one in Settings > Outbound email (update_fund_connections asksEmailProvider).' }),
        subject: input?.subject ?? '',
        body,
        cc: input?.cc ?? null,
        bcc: input?.bcc ?? null,
        period: Number.isInteger(input?.quarter) && Number.isInteger(input?.year) ? `Q${input.quarter} ${input.year}` : null,
        due_date: input?.due_date ?? null,
        recipients: recipients.map(r => ({ company: r.companyName, to: r.emails.join(', ') })),
        next: NEXT_AFTER_PREVIEW,
      }
    }

    if (input?.test === true) {
      const to = await testRecipientEmail(ctx.admin, userId)
      if (!to) throw new Error(NO_TEST_RECIPIENT)
      const out = await sendDataRequest(ctx.admin, { fundId: ctx.fundId, userId }, {
        subject: `[Test] ${String(input?.subject ?? '')}`, body_text: body, body_html: plainTextToHtml(body),
        recipients: [{ emails: [to], companyName: 'Test' }], cc: input?.cc, bcc: input?.bcc,
      })
      if (!out.ok) throw new Error(out.error)
      return { test: true, to, ...out.value }
    }

    const out = await sendDataRequest(ctx.admin, { fundId: ctx.fundId, userId }, {
      subject: input?.subject, body_text: body, body_html: plainTextToHtml(body), recipients,
      cc: input?.cc, bcc: input?.bcc, quarter: input?.quarter, year: input?.year, due_date: input?.due_date,
    })
    if (!out.ok) throw new Error(out.error)
    return out.value
  },

  company_followups: async ctx => {
    requireAdmin(ctx, 'read the company follow-ups')
    const state = await loadFollowupState(ctx.admin, ctx.fundId)
    return {
      ...state,
      note: state.request
        ? (state.request.dueDate ? undefined : 'The latest request has no responses-due date, so no follow-up is scheduled. Set one with set_company_followups dueDate.')
        : 'No data request has been sent yet (data_request_send).',
    }
  },

  set_company_followups: async (ctx, input) => {
    requireAdmin(ctx, 'change the company follow-ups')
    const saved = await saveFollowupSettings(ctx.admin, { fundId: ctx.fundId }, (input ?? {}) as Record<string, unknown>)
    if (!saved.ok) throw new Error(saved.error)
    const state = await loadFollowupState(ctx.admin, ctx.fundId)
    return { enabled: state.enabled, settings: state.settings, request: state.request, schedule: state.schedule }
  },

  send_company_followups: async (ctx, input) => {
    const userId = requireAdmin(ctx, 'send follow-ups to companies')
    const companyIds = await followupCompanyIds(ctx.admin, ctx.fundId, input?.companies)
    const mode = { kind: 'manual' as const, companyIds, userId }
    if (input?.preview === true) {
      return { preview: true, ...previewFollowups(await loadFollowupState(ctx.admin, ctx.fundId), mode), next: NEXT_AFTER_PREVIEW }
    }
    if (input?.test === true) {
      const to = await testRecipientEmail(ctx.admin, userId)
      if (!to) throw new Error(NO_TEST_RECIPIENT)
      return sendFollowups(ctx.admin, ctx.fundId, mode, { test: to })
    }
    return sendFollowups(ctx.admin, ctx.fundId, mode)
  },
}
