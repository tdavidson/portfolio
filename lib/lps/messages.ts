// The GP's LP message inbox: threads LPs start from their portal's Contact form, and the fund's
// replies. Shared by api/lps/messages and the MCP tools lp_messages, lp_message_reply and
// lp_message_status (lib/agent/lp-relations-tools.ts), so both doors read and write the same way.
//
// Each takes the investor ids the caller may see (null = every investor) and refuses a message
// outside them as not found.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getOutboundConfig, sendOutboundEmail } from '@/lib/email'
import { resolveLpRecipients } from '@/lib/lp-recipients'
import { buildLpEmailHtml, siteUrl } from '@/lib/lp-email'
import { logDelivery } from '@/lib/lp-deliveries'
import { lpVisible } from '@/lib/access/lp-scope'
import { done, fail, type Outcome } from '@/lib/service-outcome'

/** Every message, newest first: inbound threads with their replies nested, and announcements. */
export async function listLpMessages(admin: SupabaseClient, fundId: string, visibleInvestorIds: string[] | null) {
  const { data } = await (admin as any)
    .from('lp_messages')
    .select('id, from_email, subject, body, status, created_at, direction, parent_id, announcement_id, lp_investor_id, lp_investors(name)')
    .eq('fund_id', fundId)
    .order('created_at', { ascending: false })
    .limit(500)
  // Only messages from or to investors the caller can see.
  const rows = ((data ?? []) as any[]).filter(r => lpVisible(visibleInvestorIds, r.lp_investor_id))
  const repliesByParent = new Map<string, any[]>()
  for (const r of rows) {
    if (r.direction === 'outbound' && r.parent_id) {
      repliesByParent.set(r.parent_id, [...(repliesByParent.get(r.parent_id) ?? []), r])
    }
  }
  const shape = (r: any) => ({
    id: r.id,
    from_email: r.from_email,
    subject: r.subject,
    body: r.body,
    status: r.status,
    created_at: r.created_at,
    direction: r.direction ?? 'inbound',
    investor_id: r.lp_investor_id ?? null,
    investor_name: r.lp_investors?.name ?? null,
  })
  // Inbound threads, each with its replies oldest first; announcements are listed separately
  // (one row per investor collapses to one card per announcement).
  const messages = rows.filter(r => r.direction !== 'outbound').map(r => ({
    ...shape(r),
    replies: (repliesByParent.get(r.id) ?? []).slice().reverse().map(shape),
  }))
  const seen = new Set<string>()
  const announcements: any[] = []
  for (const r of rows) {
    if (r.direction !== 'outbound' || !r.announcement_id || seen.has(r.announcement_id)) continue
    seen.add(r.announcement_id)
    const group = rows.filter(x => x.announcement_id === r.announcement_id)
    announcements.push({ ...shape(r), announcement_id: r.announcement_id, recipients: group.length, investor_names: group.map(x => x.lp_investors?.name).filter(Boolean) })
  }
  return { messages, announcements }
}

export interface ReplyResult { id: string; emailed: boolean; emailError: string | null; to: string; cc: string[] }

/**
 * Reply to an LP's message: emails the LP (Cc their authorized users), records the outbound row
 * and resolves the thread. The reply is recorded first, so it is in the portal even if the email
 * fails, and the delivery log says whether it went.
 */
export async function replyToLpMessage(
  admin: SupabaseClient,
  who: { fundId: string; userId: string | null },
  visibleInvestorIds: string[] | null,
  input: { replyTo?: unknown; body?: unknown },
): Promise<Outcome<ReplyResult & { ok: true }>> {
  const { fundId, userId } = who
  const replyTo = typeof input.replyTo === 'string' ? input.replyTo : ''
  const text = typeof input.body === 'string' ? input.body.trim().slice(0, 10_000) : ''
  if (!replyTo) return fail(400, 'replyTo is required')
  if (!text) return fail(400, 'A reply needs a body')

  const db = admin as any
  const { data: original } = await db
    .from('lp_messages').select('id, fund_id, subject, from_email, lp_investor_id, lp_account_id, direction')
    .eq('id', replyTo).eq('fund_id', fundId).maybeSingle()
  if (!original || !lpVisible(visibleInvestorIds, original.lp_investor_id)) return fail(404, 'Message not found')
  if (original.direction === 'outbound') return fail(400, 'Reply to the LP’s message, not to a reply')

  // Who to email: the investor's portal account (and its authorized users), falling back to the
  // address the message came from when the investor has no account any more.
  const groups = original.lp_investor_id ? await resolveLpRecipients(db, fundId, [original.lp_investor_id]) : []
  const to = groups[0]?.primaryEmail ?? original.from_email ?? null
  const cc = groups[0]?.ccEmails ?? []
  if (!to) return fail(400, 'This LP has no email address to reply to')

  const config = await getOutboundConfig(db, fundId)
  if (!config) return fail(400, 'No outbound email provider is configured for this fund.')
  const { data: fund } = await db.from('funds').select('name').eq('id', fundId).maybeSingle()
  const fundName = (fund?.name as string | undefined) || 'Your fund'
  const subject = original.subject ? `Re: ${original.subject}` : `Re: your message to ${fundName}`

  const { data: fs } = await db.from('fund_settings').select('lp_portal_enabled').eq('fund_id', fundId).maybeSingle()
  const html = buildLpEmailHtml({
    fundName, itemTitle: subject, message: text,
    link: fs?.lp_portal_enabled ? `${siteUrl()}/portal/contact` : null, linkLabel: 'Reply in your portal',
  })

  const { data: row, error } = await db.from('lp_messages').insert({
    fund_id: fundId,
    lp_account_id: original.lp_account_id ?? null,
    lp_investor_id: original.lp_investor_id ?? null,
    from_email: null,
    subject,
    body: text,
    status: 'resolved',
    direction: 'outbound',
    parent_id: original.id,
    sent_by: userId,
  }).select('id').single()
  if (error) {
    console.error('[lps-messages-reply]', error.message)
    return fail(500, 'An unexpected error occurred.')
  }
  await db.from('lp_messages').update({ status: 'resolved' }).eq('id', original.id).eq('fund_id', fundId)

  let emailed = false
  let emailError: string | null = null
  try {
    const sent = await sendOutboundEmail(config, { to, cc: cc.length ? cc.join(', ') : undefined, subject, html })
    emailed = true
    await logDelivery(db, { fundId, kind: 'reply', itemId: row.id, lpInvestorId: original.lp_investor_id ?? null, toEmail: to, ccEmails: cc, subject, provider: config.provider, providerMessageId: sent.id ?? null, sentBy: userId })
  } catch (e) {
    emailError = (e as Error)?.message ?? 'send failed'
    await logDelivery(db, { fundId, kind: 'reply', itemId: row.id, lpInvestorId: original.lp_investor_id ?? null, toEmail: to, ccEmails: cc, subject, provider: config.provider, status: 'failed', error: emailError, sentBy: userId })
  }
  return done({ ok: true as const, id: row.id as string, emailed, emailError, to: to as string, cc })
}

/** Mark an LP's thread open or resolved. */
export async function setLpMessageStatus(
  admin: SupabaseClient,
  fundId: string,
  visibleInvestorIds: string[] | null,
  input: { id?: unknown; status?: unknown },
): Promise<Outcome<{ ok: true }>> {
  const id = typeof input.id === 'string' ? input.id : ''
  const status = input.status === 'resolved' ? 'resolved' : 'open'
  if (!id) return fail(400, 'id required')
  const db = admin as any
  const { data: msg } = await db.from('lp_messages').select('lp_investor_id').eq('id', id).eq('fund_id', fundId).maybeSingle()
  if (!msg || !lpVisible(visibleInvestorIds, msg.lp_investor_id)) return fail(404, 'Message not found')
  const { error } = await db.from('lp_messages').update({ status }).eq('id', id).eq('fund_id', fundId)
  if (error) {
    console.error('[lps-messages]', error.message)
    return fail(500, 'An unexpected error occurred.')
  }
  return done({ ok: true as const })
}
