// Where a figure came from: a holding's document (company_documents) linked to the record that
// carries the figure. A NAV statement, a capital notice and an investment transaction (a manual mark
// above all) can each point to the document that states it, so the letter checks can say whether a
// value stands on a statement at the quarter end, an older one, or a mark alone.
//
// Linking changes no figure and books nothing: it is provenance only, so it writes the column
// directly instead of going through the record's own save path (which re-derives entries).

import type { SupabaseClient } from '@supabase/supabase-js'
import { done, dbFail, fail, type Outcome } from '@/lib/service-outcome'

export type DocumentLinkTarget = 'nav_statement' | 'notice' | 'transaction'

const TABLE: Record<DocumentLinkTarget, string> = {
  nav_statement: 'fund_nav_statements',
  notice: 'fund_capital_events',
  transaction: 'investment_transactions',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The document id a caller passed: undefined when absent, null to clear, or the reason it's no id. */
export function documentIdInput(v: unknown): string | null | undefined | { error: string } {
  if (v === undefined) return undefined
  if (v === null || v === '') return null
  if (typeof v !== 'string' || !UUID.test(v.trim())) return { error: 'document_id must be a document id, from list_company_documents.' }
  return v.trim()
}

/** The document, when it is one of this holding's. */
export async function holdingDocument(
  admin: SupabaseClient, fundId: string, companyId: string, documentId: string,
): Promise<Outcome<{ id: string; filename: string }>> {
  const { data, error } = await (admin as any).from('company_documents').select('id, filename, company_id')
    .eq('fund_id', fundId).eq('id', documentId).maybeSingle()
  if (error) return dbFail(error, 'document-link')
  if (!data || data.company_id !== companyId) return fail(404, `No document ${documentId} on this holding. list_company_documents lists its documents.`)
  return done({ id: data.id, filename: data.filename })
}

/** Point a record at its document (or clear it with null). The record must be this holding's. */
export async function linkDocument(
  admin: SupabaseClient, fundId: string, target: DocumentLinkTarget, rowId: string, companyId: string, documentId: string | null,
): Promise<Outcome<{ documentId: string | null; filename?: string }>> {
  let filename: string | undefined
  if (documentId) {
    const doc = await holdingDocument(admin, fundId, companyId, documentId)
    if (!doc.ok) return doc
    filename = doc.value.filename
  }
  const { data, error } = await (admin as any).from(TABLE[target]).update({ document_id: documentId })
    .eq('fund_id', fundId).eq('company_id', companyId).eq('id', rowId).select('id')
  if (error) return dbFail(error, 'document-link')
  if (!data?.length) return fail(404, `No ${target.replace('_', ' ')} ${rowId} on this holding.`)
  return done({ documentId, ...(filename ? { filename } : {}) })
}
