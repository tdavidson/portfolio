// Hand one message read from a connected mailbox (a member's own, or the fund's deal intake mailbox)
// to the inbound pipeline, as the webhook routes do
// for mail sent to the inbound address: store it in inbound_emails, keep its attachments in Storage
// (after the safety scan), then run the pipeline.
//
// A message is taken once per fund, by its Message-ID: the claim in mailbox_messages comes first,
// so two members who both received it, or a push and the daily catch-up racing, never take it
// twice. Mail that already reached the inbound address (a forward) is matched by fingerprint.

import type { SupabaseClient } from '@supabase/supabase-js'
import { toPostmarkPayload, type NormalizedEmailPayload } from '@/lib/pipeline/normalizePayload'
import { runPipeline } from '@/lib/pipeline/processEmail'
import { checkFundMember } from '@/lib/pipeline/checkFundMember'
import { recordSenderVerified } from '@/lib/pipeline/sender-verified'
import { emailFingerprint } from '@/lib/pipeline/emailFingerprint'
import { scanFileAsync } from '@/lib/security/scan-file'
import type { Json } from '@/lib/types/database'
import type { MailboxConnection } from './types'

export type IngestOutcome = 'taken' | 'duplicate' | 'failed'

/** The key a message is taken by: its Message-ID, else the provider's own id. */
export function messageKey(conn: Pick<MailboxConnection, 'provider'>, messageId: string | null | undefined, providerId: string): string {
  const id = (messageId ?? '').trim().replace(/^<|>$/g, '').toLowerCase()
  return id || `${conn.provider}:${providerId}`
}

/** True when this fund has already taken the message. */
export async function alreadyTaken(admin: SupabaseClient, fundId: string, key: string): Promise<boolean> {
  const { data } = await (admin as any).from('mailbox_messages').select('id').eq('fund_id', fundId).eq('rfc_message_id', key).maybeSingle()
  return !!data
}

export async function ingestMessage(
  admin: SupabaseClient,
  conn: MailboxConnection,
  normalized: NormalizedEmailPayload,
  opts: { providerMessageId: string; sent: boolean },
): Promise<IngestOutcome> {
  const key = messageKey(conn, normalized.messageId, opts.providerMessageId)

  // Claim it first. The unique (fund_id, rfc_message_id) makes a second claim fail.
  const { data: claim, error: claimError } = await (admin as any).from('mailbox_messages')
    .insert({ fund_id: conn.fundId, connection_id: conn.id, rfc_message_id: key, provider_message_id: opts.providerMessageId })
    .select('id').single()
  if (claimError || !claim) return 'duplicate'

  const payload = toPostmarkPayload(normalized)
  const fromAddress = normalized.from
  const fingerprint = emailFingerprint(fromAddress, payload.Subject ?? null, payload.Date ?? null, payload.MessageID ?? null)
  const { data: existing } = await (admin as any).from('inbound_emails').select('id')
    .eq('fund_id', conn.fundId).eq('email_fingerprint', fingerprint).maybeSingle()
  if (existing) {
    await (admin as any).from('mailbox_messages').update({ inbound_email_id: existing.id }).eq('id', claim.id)
    return 'duplicate'
  }

  // Only mail in the member's own Sent folder is known to be from them. Anything received that
  // claims a member's address is treated as anyone else's mail.
  const fundMember = opts.sent ? await checkFundMember(admin as any, conn.fundId, fromAddress) : null

  const stripped = {
    ...payload,
    Attachments: (payload.Attachments ?? []).map(a => ({ Name: a.Name, ContentType: a.ContentType, ContentLength: a.ContentLength })),
    MailboxSource: { provider: conn.provider, mailbox: conn.mailboxAddress || conn.email, folder: opts.sent ? 'sent' : 'inbox', purpose: conn.purpose },
  }
  const { data: row, error: insertError } = await (admin as any).from('inbound_emails').insert({
    fund_id: conn.fundId,
    from_address: fromAddress,
    subject: payload.Subject || null,
    raw_payload: stripped as unknown as Json,
    processing_status: 'pending',
    attachments_count: payload.Attachments?.length ?? 0,
    email_fingerprint: fingerprint,
  }).select('id').single()
  if (insertError || !row) {
    // Let a later run try again.
    await (admin as any).from('mailbox_messages').delete().eq('id', claim.id)
    return 'failed'
  }
  const inboundId: string = row.id
  await (admin as any).from('mailbox_messages').update({ inbound_email_id: inboundId }).eq('id', claim.id)
  await recordSenderVerified(admin as any, inboundId, !!fundMember)

  if (payload.Attachments?.length) {
    const kept = []
    for (let i = 0; i < payload.Attachments.length; i++) {
      const att = payload.Attachments[i]
      const buffer = Buffer.from(att.Content ?? '', 'base64')
      const scan = await scanFileAsync(buffer, att.Name, att.ContentType)
      if (!scan.safe) {
        kept.push({ Name: att.Name, ContentType: att.ContentType, ContentLength: att.ContentLength, ContentError: `Safety scan failed: ${scan.reason ?? 'unknown reason'}` })
        att.Content = undefined
        att.ContentError = 'Safety scan failed'
        continue
      }
      const safeName = `${i}_${att.Name.replace(/[\/\\:*?"<>|]/g, '_').replace(/\.\./g, '_')}`
      const storagePath = `${inboundId}/${safeName}`
      const { error } = await admin.storage.from('email-attachments').upload(storagePath, buffer, { contentType: att.ContentType })
      kept.push(error
        ? { Name: att.Name, ContentType: att.ContentType, ContentLength: att.ContentLength, ContentError: 'Could not be stored' }
        : { Name: att.Name, ContentType: att.ContentType, ContentLength: att.ContentLength, StoragePath: storagePath })
    }
    await (admin as any).from('inbound_emails').update({ raw_payload: { ...stripped, Attachments: kept } as unknown as Json }).eq('id', inboundId)
  }

  try {
    await (admin as any).from('inbound_emails').update({ processing_status: 'processing' }).eq('id', inboundId)
    await runPipeline(admin as any, inboundId, conn.fundId, payload, fundMember ? { userId: fundMember.user_id } : null)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await (admin as any).from('inbound_emails').update({ processing_status: 'failed', processing_error: message.slice(0, 500) }).eq('id', inboundId)
  }
  return 'taken'
}
