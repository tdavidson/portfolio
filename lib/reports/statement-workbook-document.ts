// The statement workpaper .xlsx, served two ways: the Statements page's export
// (app/api/accounting/statements/export) and the assistant's download link
// (financial_statements_workbook, app/api/agent/reports/[token]). Kept out of documents.ts so the
// export route does not pull in the PDF renderer. Whether the caller may have it is the caller's check.

import * as XLSX from 'xlsx'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildStatementPackage } from '@/lib/accounting/statement-package'
import { buildStatementWorkbook } from '@/lib/accounting/statement-workbook'

const safeName = (s: string) => s.replace(/[^a-zA-Z0-9\-]/g, '-')

/** `sp` is the statements query: preset or start/end, asOf, compare, basis (as financial_statements). */
export async function statementWorkbookDocument(
  admin: SupabaseClient, fundId: string, group: string, sp: URLSearchParams,
): Promise<{ body: Buffer; fileName: string; contentType: string }> {
  const [pkg, { data: fund }] = await Promise.all([
    buildStatementPackage(admin, fundId, group, sp),
    (admin as any).from('funds').select('name').eq('id', fundId).maybeSingle() as Promise<{ data: { name: string } | null }>,
  ])
  const wb = buildStatementWorkbook(pkg, { fundName: fund?.name ?? 'Fund', vehicle: group, generatedAt: new Date().toISOString() })
  const body = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  const asOf = pkg.payload.period.end ?? new Date().toISOString().split('T')[0]
  return {
    body,
    fileName: `${safeName(`workpapers-${group}-${asOf}`)}.xlsx`,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }
}
