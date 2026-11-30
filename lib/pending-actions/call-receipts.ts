// Sending receipts for a capital call's funded lines, staged from a chat (send_call_receipts) and
// approved by a person: in the app, under Approvals, or from their own chat on an explicit yes.
//
// As the notices (call-notices.ts): the chat shows preview_call_receipts first and stages with its
// previewToken, and the executor that renders the receipts runs only where Chromium ships: the
// browser's approve route (call-receipts-send.ts) or, from a chat, app/api/agent/call-notices/publish.
// A script's key supplies none and is refused. Not admin-only: the receipt route is not either.

import type { ActionDeps, PreviewResult } from './types'
import { resolveVehicle } from '@/lib/accounting/vehicle-resolver'
import { describeCallReceipts, reviewCallReceipts } from '@/lib/accounting/receipt-review'
import { normalizeNoticeEmail } from '@/lib/accounting/distribution-notice-review'
import { CONFIRM_IN_APP_MESSAGE } from './call-notices'

export interface SendCallReceiptsInput {
  vehicle?: string
  callId: string
  /** Only these funded lines; omitted = every line due a receipt. */
  lineIds?: string[] | null
  /** Also email each partner their receipt; omitted = filed in the portal only. */
  email?: { delivery?: 'link' | 'attachment' | 'both'; subject?: string | null; message?: string | null } | null
  previewToken: string
}

export const STALE_RECEIPT_PREVIEW_MESSAGE =
  'These receipts or their recipients have changed since they were previewed (money arrived, a receipt went out, or an ' +
  'email address changed). Nothing was sent. Reject this, preview the receipts again and stage a new request.'

export async function previewSendCallReceipts(deps: ActionDeps, input: SendCallReceiptsInput): Promise<PreviewResult> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const out = await reviewCallReceipts(deps.admin, { fundId: deps.fundId, group }, String(input.callId ?? ''), {
    lineIds: input.lineIds, email: normalizeNoticeEmail(input.email),
  })
  if (!out.ok) {
    return {
      summary: `Send receipts for a capital call on ${group} that can no longer be receipted.`,
      details: { vehicle: group, flags: [{ code: 'not_receiptable', severity: 'blocker', message: out.error }] },
    }
  }
  const review = out.value
  const flags = input.previewToken === review.previewToken
    ? review.flags
    : [{ code: 'changed_since_preview', severity: 'blocker' as const, message: STALE_RECEIPT_PREVIEW_MESSAGE }, ...review.flags]
  return {
    summary: describeCallReceipts(review),
    details: {
      vehicle: group,
      call: review.call,
      receipts: review.receipts.map(r => ({
        partner: r.name, received: r.received, receivedOn: r.receivedOn, outstanding: r.outstanding, lastReceiptAt: r.lastReceiptAt,
        ...(review.email ? { emailTo: r.to, cc: r.cc, by: r.via === 'contact' ? 'contact or notice email, PDF attached' : r.via === 'portal' ? 'portal account' : null } : {}),
      })),
      email: review.email,
      flags,
    },
  }
}

export async function executeSendCallReceiptsElsewhere(): Promise<Record<string, unknown>> {
  throw new Error(CONFIRM_IN_APP_MESSAGE)
}
