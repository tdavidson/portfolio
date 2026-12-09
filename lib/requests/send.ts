// Sending the quarterly data request to portfolio companies: one email per company, all of its
// contact addresses in To, then one email_requests row for the send. Shared by the Asks page
// (app/api/requests/send) and the data_request_send MCP tool, so both check and record the same way.

import type { SupabaseClient } from '@supabase/supabase-js'
import { sanitizeHtml } from '@/lib/sanitize-html'
import { getOutboundConfig, newMessageId, parseAddressList, sendOutboundEmail } from '@/lib/email'
import { parseDueDate } from '@/lib/requests/response-status'

export interface DataRequestRecipient { emails: string[]; companyName: string }

export interface DataRequestInput {
  subject?: unknown
  body_html?: unknown
  body_text?: unknown
  recipients?: unknown
  quarter_label?: unknown
  cc?: unknown
  bcc?: unknown
  from_name?: unknown
  from_address?: unknown
  quarter?: unknown
  year?: unknown
  due_date?: unknown
}

export interface DataRequestResult {
  sent: number
  failed: number
  results: { emails: string; success: boolean; error?: string; messageId?: string }[]
  warning?: string
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** Plain text as the Asks page sends it: escaped, line breaks kept. */
export function plainTextToHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').split('\n').join('<br>\n')
}

export async function sendDataRequest(
  admin: SupabaseClient,
  ctx: { fundId: string; userId: string },
  input: DataRequestInput,
): Promise<{ ok: true; value: DataRequestResult } | { ok: false; error: string }> {
  const subject = str(input.subject).trim()
  const bodyHtml = str(input.body_html).trim()
  const bodyText = str(input.body_text).trim()
  const recipients = Array.isArray(input.recipients) ? input.recipients as DataRequestRecipient[] : []

  if (!subject) return { ok: false, error: 'Subject is required' }
  if (!bodyHtml && !bodyText) return { ok: false, error: 'Body is required' }
  if (!recipients.length) return { ok: false, error: 'No recipients selected' }
  for (const r of recipients) {
    if (!r || !Array.isArray(r.emails) || r.emails.length === 0 || r.emails.some(e => typeof e !== 'string')) {
      return { ok: false, error: 'Each recipient needs at least one email address' }
    }
  }

  // Cc/Bcc are free text, so normalize before they reach a provider (or a MIME header)
  const ccList = parseAddressList(str(input.cc))
  if (ccList.invalid) return { ok: false, error: `Invalid CC address: ${ccList.invalid}` }
  const bccList = parseAddressList(str(input.bcc))
  if (bccList.invalid) return { ok: false, error: `Invalid BCC address: ${bccList.invalid}` }

  // Which quarter this request asks about and when responses are due — the ops-reminders and the
  // company follow-ups key off both. Optional: a test send omits them and is never counted as sent.
  const quarter = input.quarter
  const year = input.year
  const period = Number.isInteger(quarter) && (quarter as number) >= 1 && (quarter as number) <= 4 && Number.isInteger(year) && (year as number) >= 2000 && (year as number) <= 2100
    ? { quarter: Number(quarter), year: Number(year) }
    : null
  if ((quarter != null || year != null) && !period) return { ok: false, error: 'Invalid quarter' }
  const dueDate = parseDueDate(input.due_date)
  if (input.due_date && !dueDate) return { ok: false, error: 'Invalid responses-due date' }

  const config = await getOutboundConfig(admin, ctx.fundId, 'asks')
  if (!config) return { ok: false, error: 'No outbound email provider configured. Set one up in Settings.' }

  let from: string | undefined
  const fromAddress = str(input.from_address).trim()
  const fromName = str(input.from_name).trim()
  if (fromAddress) from = fromName ? `${fromName} <${fromAddress}>` : fromAddress

  const html = sanitizeHtml(bodyHtml || plainTextToHtml(bodyText))
  const results: DataRequestResult['results'] = []
  // Each company's email, kept so follow-ups can reply in the same conversation.
  const sentMessages: { companyName: string; providerMessageId: string | null; threadId: string | null; rfcMessageId: string }[] = []
  for (const recipient of recipients) {
    const toAddresses = recipient.emails.join(', ')
    const rfcMessageId = newMessageId(fromAddress || null)
    try {
      const result = await sendOutboundEmail(config, { to: toAddresses, from, subject, html, cc: ccList.value, bcc: bccList.value, messageId: rfcMessageId })
      results.push({ emails: toAddresses, success: true, messageId: result.id?.toString() })
      sentMessages.push({ companyName: recipient.companyName, providerMessageId: result.id?.toString() ?? null, threadId: result.threadId ?? null, rfcMessageId })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error'
      console.error(`Failed to send to ${toAddresses}:`, err)
      results.push({ emails: toAddresses, success: false, error: msg })
    }
  }

  const sent = results.filter(r => r.success).length
  const failed = results.filter(r => !r.success).length

  const { data: recorded, error: recordError } = await admin.from('email_requests').insert({
    fund_id: ctx.fundId,
    subject,
    body_html: sanitizeHtml(bodyText || bodyHtml),
    recipients,
    quarter_label: str(input.quarter_label).trim() || (period ? `Q${period.quarter} ${period.year}` : null),
    quarter: period?.quarter ?? null,
    year: period?.year ?? null,
    due_date: dueDate,
    sent_by: ctx.userId,
    status: 'sent',
    sent_at: new Date().toISOString(),
    cc: ccList.value ?? null,
    bcc: bccList.value ?? null,
    send_results: { sent, failed, details: results },
  } as any).select('id').maybeSingle()

  // Best effort: without these rows follow-ups still go out, with their own subject.
  const requestId = (recorded as { id?: string } | null)?.id
  if (requestId && period && sentMessages.length) {
    try {
      const { data: companies } = await (admin as any).from('companies').select('id, name').eq('fund_id', ctx.fundId).eq('holding_type', 'company')
      const byName = new Map(((companies ?? []) as { id: string; name: string }[]).map(c => [c.name.trim().toLowerCase(), c.id]))
      const rows = sentMessages
        .map(m => ({ m, companyId: byName.get(m.companyName.trim().toLowerCase()) }))
        .filter(x => x.companyId)
        .map(({ m, companyId }) => ({
          fund_id: ctx.fundId, request_id: requestId, company_id: companyId, provider: config.provider,
          provider_message_id: m.providerMessageId, thread_id: m.threadId, rfc_message_id: m.rfcMessageId, subject,
        }))
      if (rows.length) {
        const { error } = await (admin as any).from('email_request_messages').insert(rows)
        if (error) console.error('[requests-send] email_request_messages insert failed', error.message)
      }
    } catch (err) {
      console.error('[requests-send] could not record request messages', err)
    }
  }

  // The mail has already gone out, so this is not a failure, but say so: without the row the
  // reminders and follow-ups for this quarter never fire.
  if (recordError) console.error('[requests-send] email_requests insert failed', recordError)

  return {
    ok: true,
    value: {
      sent,
      failed,
      results,
      ...(recordError ? { warning: 'Emails were sent, but the request could not be recorded — reminders for this quarter will not work.' } : {}),
    },
  }
}
