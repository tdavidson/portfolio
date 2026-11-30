// What sending receipts for a capital call's funded lines would do, before anything goes out: the
// chat twin of the receipt dialog's preview (api/accounting/notices/receipt with preview: true).
//
// A receipt is filed in the partner's portal and, with email, sent to them, so a chat shows this
// review first and stages send_call_receipts with its token (lib/pending-actions/call-receipts.ts).
// The token fingerprints every line's figures, the email and who it would reach; sending refuses
// when any of it changed since.
//
// Reads only. Nothing here renders a PDF (lib/pdf-routes.mjs).

import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { receiptCandidates, type ReceiptCandidate } from './receipt-candidates'
import { roundCents } from './ledger'
import type { DistributionNoticeEmail as NoticeEmail } from './distribution-notice-review'
import { getOutboundConfig } from '@/lib/email'
import { resolveLpEmailRecipients } from '@/lib/lp-recipients'
import type { DraftFlag } from '@/lib/drafting/checks'
import { done, fail, type Outcome } from '@/lib/service-outcome'

export interface ReceiptPreviewLine extends ReceiptCandidate {
  /** Who the email would go to, when emailing. */
  to: string | null
  cc: string[]
  via: 'portal' | 'contact' | null
  /** Why this partner would not be emailed, or could not open the receipt. */
  unreachable: string | null
}

export interface CallReceiptReview {
  vehicle: string
  call: { id: string; date: string; number: number | null; description: string | null }
  /** The lines a receipt would go to. */
  receipts: ReceiptPreviewLine[]
  /** Every funded line, for choosing others (lineIds). */
  candidates: ReceiptCandidate[]
  email: NoticeEmail | null
  portalEnabled: boolean
  flags: DraftFlag[]
  previewToken: string
}

export function callReceiptFingerprint(parts: {
  callId: string
  lines: ReceiptPreviewLine[]
  email: NoticeEmail | null
}): string {
  const lines = [...parts.lines]
    .sort((a, b) => a.lineId.localeCompare(b.lineId))
    .map(l => [l.lineId, l.lpEntityId, roundCents(l.received), l.receivedOn, roundCents(l.outstanding), l.lastReceiptAt, l.investorId])
  const recipients = parts.email ? parts.lines.map(l => [l.lineId, l.to, [...l.cc].sort()]).sort() : null
  return createHash('sha256').update(JSON.stringify([parts.callId, lines, parts.email, recipients])).digest('hex').slice(0, 32)
}

export async function reviewCallReceipts(
  admin: SupabaseClient,
  ctx: { fundId: string; group: string },
  callId: string,
  opts: { lineIds?: string[] | null; email?: NoticeEmail | null } = {},
): Promise<Outcome<CallReceiptReview>> {
  const found = await receiptCandidates(admin, ctx.fundId, ctx.group, callId)
  if ('error' in found) return fail(found.status, found.error)
  const requested = (opts.lineIds ?? []).filter(Boolean)
  const unknown = requested.filter(id => !found.candidates.some(c => c.lineId === id))
  if (unknown.length) return fail(400, `Not funded lines on this call: ${unknown.join(', ')}.`)
  // As sendReceipts: the lines asked for, else every line that is due.
  const targets = found.candidates.filter(c => requested.length === 0 ? c.due : requested.includes(c.lineId))
  const email = opts.email ?? null

  const investorIds = Array.from(new Set(targets.map(t => t.investorId).filter(Boolean) as string[]))
  const [groups, fs, config] = await Promise.all([
    resolveLpEmailRecipients(admin, ctx.fundId, investorIds),
    (admin as any).from('fund_settings').select('lp_portal_enabled').eq('fund_id', ctx.fundId).maybeSingle(),
    getOutboundConfig(admin, ctx.fundId),
  ])
  const portalEnabled = !!(fs as any)?.data?.lp_portal_enabled
  const byInvestor = new Map<string, { to: string; cc: string[]; viaContact: boolean }>()
  for (const g of groups) for (const inv of g.investorIds) byInvestor.set(inv, { to: g.primaryEmail, cc: g.ccEmails, viaContact: g.viaContact })

  const receipts: ReceiptPreviewLine[] = targets.map(c => {
    const g = c.investorId ? byInvestor.get(c.investorId) : undefined
    return {
      ...c,
      to: g?.to ?? null,
      cc: g?.cc ?? [],
      via: g ? (g.viaContact ? 'contact' : 'portal') : null,
      unreachable: !c.investorId ? 'No linked LP investor, so the receipt is filed but nobody can open it.'
        : !g ? 'No portal account, contact email or notice email.'
        : null,
    }
  })

  const flags: DraftFlag[] = []
  if (receipts.length === 0) {
    flags.push({ code: 'nothing_to_receipt', severity: 'blocker', message: 'No selected line has money against it that has not been receipted. Pass lineIds to send a receipt again.' })
  }
  for (const r of receipts.filter(r => r.settlementReview)) {
    flags.push({ code: 'settlement_review', severity: 'blocker', subject: r.lpEntityId, message: `${r.name}: reconcile the manual payment with the accounting records before sending a receipt.` })
  }
  if (email) {
    if (!config) flags.push({ code: 'no_email_provider', severity: 'blocker', message: 'No outbound email provider is configured for this fund, so nothing can be emailed.' })
    if (!portalEnabled && email.delivery !== 'attachment') {
      flags.push({ code: 'portal_off_link', severity: 'blocker', message: 'The LP portal is off, so a portal link would not work. Send the receipts as PDF attachments instead.' })
    }
  } else if (!portalEnabled) {
    flags.push({ code: 'portal_off', severity: 'warning', message: 'The LP portal is off, so no partner can open a filed receipt. Email them as PDF attachments instead.' })
  }
  for (const r of receipts.filter(r => r.unreachable)) {
    flags.push({ code: email ? 'not_emailed' : 'not_shared', severity: 'warning', subject: r.lpEntityId, message: `${r.name}: ${r.unreachable}` })
  }

  return done({
    vehicle: ctx.group,
    call: found.call,
    receipts,
    candidates: found.candidates,
    email,
    portalEnabled,
    flags,
    previewToken: callReceiptFingerprint({ callId, lines: receipts, email }),
  })
}

export function describeCallReceipts(r: CallReceiptReview): string {
  const call = `capital call${r.call.number ? ` No. ${r.call.number}` : ''} of ${r.call.date}`
  const send = r.email
    ? `, and email ${r.receipts.filter(x => !x.unreachable).length} of them (${r.email.delivery === 'attachment' ? 'PDF attached' : r.email.delivery === 'link' ? 'portal link' : 'link and PDF'})`
    : ''
  return `File ${r.receipts.length} receipt${r.receipts.length === 1 ? '' : 's'} for ${call} on ${r.vehicle} in the partners' LP portals${send}.`
}
