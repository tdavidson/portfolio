// The real approval of a staged send_call_receipts (call-receipts.ts). Imported only by routes that
// ship Chromium (lib/pdf-routes.mjs): rendering each receipt launches it.

import type { ActionDeps } from './types'
import { resolveVehicle } from '@/lib/accounting/vehicle-resolver'
import { reviewCallReceipts } from '@/lib/accounting/receipt-review'
import { normalizeNoticeEmail } from '@/lib/accounting/distribution-notice-review'
import { sendReceipts } from '@/lib/accounting/notices'
import { unwrap } from '@/lib/service-outcome'
import { STALE_RECEIPT_PREVIEW_MESSAGE, type SendCallReceiptsInput } from './call-receipts'

export async function executeSendCallReceipts(deps: ActionDeps, input: SendCallReceiptsInput): Promise<Record<string, unknown>> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const callId = String(input.callId ?? '')
  const email = normalizeNoticeEmail(input.email)
  // Re-read now: what goes out, and to whom, must be what the approver was shown.
  const review = unwrap(await reviewCallReceipts(deps.admin, { fundId: deps.fundId, group }, callId, { lineIds: input.lineIds, email }))
  if (input.previewToken !== review.previewToken) throw new Error(STALE_RECEIPT_PREVIEW_MESSAGE)
  const blockers = review.flags.filter(f => f.severity === 'blocker')
  if (blockers.length) throw new Error(blockers.map(f => f.message).join(' '))

  const out = await sendReceipts(deps.admin, { fundId: deps.fundId, group, userId: deps.userId }, callId, {
    // Exactly the lines reviewed, so "every line due" cannot widen between preview and send.
    lineIds: review.receipts.map(r => r.lineId),
    email,
  })
  if ('error' in out) throw new Error(out.error)
  return { callId, receipts: out.receipts.length, errors: out.errors, ...(out.send ? { sent: out.send.sent, failures: out.send.failures, skipped: out.send.skipped } : {}) }
}
