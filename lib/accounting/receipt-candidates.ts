// Which funded lines of a capital call a receipt would go to. Reads only, and renders nothing, so
// both the receipt route (api/accounting/notices/receipt) and a chat's preview_call_receipts can
// import it without pulling headless Chrome into their bundle (lib/pdf-routes.mjs). Sending lives in
// notices.ts (sendReceipts).

import type { SupabaseClient } from '@supabase/supabase-js'
import { listCapitalCalls } from './capital-calls'
import { listDeliveries, lastSentByItem } from '@/lib/lp-deliveries'

export interface ReceiptCandidate {
  lineId: string
  lpEntityId: string
  name: string
  /** What has arrived against the line, and when the latest of it arrived. */
  received: number
  receivedOn: string | null
  settlementReview?: string
  outstanding: number
  /** The last receipt emailed for this line, if any. */
  lastReceiptAt: string | null
  /** True when money arrived after the last receipt — the default selection. */
  due: boolean
  investorId: string | null
}

/**
 * Which lines on a call have money against them, and which of those have not yet been receipted
 * for it. Nothing is written.
 */
export async function receiptCandidates(
  admin: SupabaseClient,
  fundId: string,
  group: string,
  callId: string,
): Promise<{ call: { id: string; date: string; number: number | null; description: string | null } ; candidates: ReceiptCandidate[] } | { error: string; status: number }> {
  const calls = await listCapitalCalls(admin, fundId, group)
  const call = calls.find(c => c.id === callId)
  if (!call) return { error: 'Capital call not found on this vehicle', status: 404 }
  const funded = call.lines.filter(l => l.settled > 0.005)
  const [sentBefore, entityRows] = await Promise.all([
    listDeliveries(admin, fundId, 'receipt', funded.map(l => l.id)),
    admin.from('lp_entities' as any).select('id, investor_id').eq('fund_id', fundId).in('id', funded.map(l => l.lpEntityId)),
  ])
  const last = lastSentByItem(sentBefore)
  const investorByEntity = new Map<string, string | null>(
    (((entityRows as any).data as any[]) ?? []).map(e => [e.id as string, (e.investor_id ?? null) as string | null])
  )
  return {
    call: { id: call.id, date: call.callDate, number: call.callNumber, description: call.description },
    candidates: funded.map(l => {
      const lastAt = last.get(l.id)?.sentAt ?? null
      // A receipt is due when money arrived after the last one went out. The funding date is a
      // day; the delivery a timestamp — compare on the day, so a receipt sent the day of the wire
      // counts as covering it.
      const due = !lastAt || (!!l.lastSettlementOn && l.lastSettlementOn > lastAt.slice(0, 10))
      return {
        lineId: l.id, lpEntityId: l.lpEntityId, name: l.name,
        received: l.settled, receivedOn: l.lastSettlementOn, outstanding: l.outstanding,
        settlementReview: l.settlementReview, lastReceiptAt: lastAt, due: due && !l.settlementReview, investorId: investorByEntity.get(l.lpEntityId) ?? null,
      }
    }),
  }
}
