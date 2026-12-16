// Who may unpost a posted entry: an admin, or the person who made it. "Made it" is the member who
// created the entry or the one who posted it, read from the ledger's own audit trail (a single post
// or a bulk post that named it). Shared by the journal's unpost (lib/accounting/journal-state.ts) and
// the Bank page's unpost (lib/accounting/bank-actions.ts), so the web and the tools answer alike.

import type { SupabaseClient } from '@supabase/supabase-js'
import { ACTUAL_BOOK } from './books'

export const UNPOST_OTHERS_REFUSAL = 'Only an admin or the person who made this entry can unpost it.'

export async function mayUnpostEntry(
  admin: SupabaseClient,
  who: { fundId: string; userId: string | null; role: string | null | undefined },
  entryId: string,
): Promise<boolean> {
  if (who.role === 'admin') return true
  if (!who.userId) return false
  const db = admin as any
  const [{ data: entry }, { data: posts }, { data: bulk }] = await Promise.all([
    db.from('journal_entries').select('created_by').eq('book', ACTUAL_BOOK).eq('id', entryId).eq('fund_id', who.fundId).maybeSingle(),
    db.from('accounting_audit_events').select('actor_id').eq('fund_id', who.fundId)
      .eq('action', 'entry.post').eq('subject_type', 'journal_entry').eq('subject_id', entryId).eq('actor_id', who.userId).limit(1),
    db.from('accounting_audit_events').select('actor_id').eq('fund_id', who.fundId)
      .eq('action', 'entries.bulk_post').eq('actor_id', who.userId).contains('details', { entryIds: [entryId] }).limit(1),
  ])
  if ((entry as { created_by?: string | null } | null)?.created_by === who.userId) return true
  return ((posts as unknown[] | null)?.length ?? 0) > 0 || ((bulk as unknown[] | null)?.length ?? 0) > 0
}
