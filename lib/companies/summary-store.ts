import type { SupabaseClient } from '@supabase/supabase-js'

// A company's stored AI summaries (company_summaries), newest first: what the company page shows
// and what Clear wipes so the next generate starts fresh. Shared by GET and DELETE
// /api/companies/[id]/summary and the company_summary and clear_company_summary tools. The caller
// has already resolved the company to its fund.

export interface StoredSummaries {
  summary: string | null
  period_label?: string | null
  generated_at: string | null
  history: { id: string; summary_text: string; period_label: string | null; created_at: string }[]
}

export async function loadCompanySummaries(admin: SupabaseClient, companyId: string): Promise<StoredSummaries> {
  const { data: summaries } = await (admin as any)
    .from('company_summaries')
    .select('id, summary_text, period_label, created_at')
    .eq('company_id', companyId)
    .order('created_at', { ascending: false })
    .limit(50) as { data: { id: string; summary_text: string; period_label: string | null; created_at: string }[] | null }

  if (!summaries || summaries.length === 0) return { summary: null, generated_at: null, history: [] }
  const latest = summaries[0]
  return {
    summary: latest.summary_text,
    period_label: latest.period_label,
    generated_at: latest.created_at,
    history: summaries.map(s => ({ id: s.id, summary_text: s.summary_text, period_label: s.period_label, created_at: s.created_at })),
  }
}

export async function clearCompanySummaries(admin: SupabaseClient, companyId: string): Promise<{ error: { message: string } | null; cleared: number }> {
  const { data, error } = await (admin as any).from('company_summaries').delete().eq('company_id', companyId).select('id')
  return { error, cleared: ((data as unknown[]) ?? []).length }
}
