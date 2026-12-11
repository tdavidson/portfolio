// Linked in-kind proceeds: an investment paid in kind can name the exit (proceeds row) whose
// in-kind consideration paid for it. Linked, computeSummary counts that value once across the
// fund (lib/investments.ts). The proceeds row's in_kind_rolled is kept by a database trigger
// (migration 20261211160000); this module only checks a link before it is written.

import type { SupabaseClient } from '@supabase/supabase-js'

export interface InKindLinkInput {
  fundId: string
  /** The proceeds row named as the source. */
  sourceTxnId: string
  /** The receiving row: its type, company, entity and in-kind amount. */
  receiver: { id?: string | null; transaction_type: string; company_id: string; portfolio_group: string | null; consideration_in_kind: number | null; investment_cost: number | null }
  /** The caller's writable entities; null = every entity. */
  writeNames: string[] | null
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** Why the link cannot be made, or null when it can. Pure on the rows given. */
export function inKindLinkProblem(
  source: { id: string; fund_id: string; company_id: string; transaction_type: string; portfolio_group: string | null; consideration_in_kind: number | null; in_kind_rolled: number | null } | null,
  input: InKindLinkInput,
  alreadyLinkedByReceiver: number,
): string | null {
  const rc = input.receiver
  if (rc.transaction_type !== 'investment') return 'in_kind_from_txn_id goes on an investment: the asset received in kind.'
  const inKind = Number(rc.consideration_in_kind ?? 0)
  if (!(inKind > 0)) return 'Set consideration_in_kind on the receipt (the part of its cost paid in kind) to link it to the exit that paid it.'
  if (inKind > Number(rc.investment_cost ?? 0) + 0.005) return 'consideration_in_kind cannot exceed the receipt\'s investment_cost.'
  if (!source || source.fund_id !== input.fundId) return 'in_kind_from_txn_id must be a proceeds transaction in this fund (list_investments gives the id).'
  if (source.transaction_type !== 'proceeds') return 'in_kind_from_txn_id must name a proceeds (exit) transaction.'
  if (source.company_id === rc.company_id) return 'An exit paid in kind is received as a different holding than the one exited.'
  if ((source.portfolio_group ?? null) !== (rc.portfolio_group ?? null)) return 'The receipt must be in the same entity as the exit that paid it.'
  if (input.writeNames && source.portfolio_group && !input.writeNames.includes(source.portfolio_group)) return 'You cannot link to that entity\'s transactions.'
  const sourceInKind = Number(source.consideration_in_kind ?? 0)
  if (!(sourceInKind > 0)) return 'That exit was paid in cash: set consideration_in_kind on it first.'
  // What other receipts already take, leaving out this receipt's own earlier link.
  const takenByOthers = Math.max(0, Number(source.in_kind_rolled ?? 0) - alreadyLinkedByReceiver)
  const left = r2(sourceInKind - takenByOthers)
  if (inKind > left + 0.005) return `That exit has ${left.toFixed(2)} of in-kind consideration left to link; this receipt takes ${inKind.toFixed(2)}.`
  return null
}

/** Read the source (and the receiver's current link) and check the link. */
export async function validateInKindLink(admin: SupabaseClient, input: InKindLinkInput): Promise<string | null> {
  const db = admin as any
  const { data: source, error } = await db.from('investment_transactions')
    .select('id, fund_id, company_id, transaction_type, portfolio_group, consideration_in_kind, in_kind_rolled')
    .eq('id', input.sourceTxnId).maybeSingle()
  if (error) return 'The exit named in in_kind_from_txn_id could not be read.'
  let already = 0
  if (input.receiver.id) {
    const { data: cur } = await db.from('investment_transactions').select('in_kind_from_txn_id, consideration_in_kind').eq('id', input.receiver.id).maybeSingle()
    if (cur?.in_kind_from_txn_id === input.sourceTxnId) already = Number(cur.consideration_in_kind ?? 0)
  }
  return inKindLinkProblem(source ?? null, input, already)
}
