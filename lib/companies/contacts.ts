// A portfolio company's contacts (docs/spec/portfolio-monitoring.md §2): name, email, title, and
// whether they are the primary contact and whether they report metrics. Requests go to every
// contact who reports metrics; `companies.contact_email` is kept as that list by a trigger
// (20261209220000_company_contacts_and_request_threads.sql), so sender matching keeps working.
//
// One implementation for the company page (app/api/companies/[id]/contacts) and the
// company_contacts / company_contacts_save tools.

import type { SupabaseClient } from '@supabase/supabase-js'
import { EMAIL_RE } from '@/lib/deals/submission-validation'

export interface CompanyContact {
  id?: string
  name: string | null
  email: string
  title: string | null
  isPrimary: boolean
  reportsMetrics: boolean
}

const MAX_CONTACTS = 50
const MAX_TEXT = 200

function text(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/[\r\n]+/g, ' ').trim()
  return t ? t.slice(0, MAX_TEXT) : null
}

/**
 * Check a whole contact list as sent by the page or a tool. Emails are lowercased and must be
 * unique; at most one contact is primary (the first one marked wins).
 */
export function parseContacts(input: unknown): { value: CompanyContact[] } | { error: string } {
  if (!Array.isArray(input)) return { error: 'contacts must be a list.' }
  if (input.length > MAX_CONTACTS) return { error: `At most ${MAX_CONTACTS} contacts per company.` }
  const seen = new Set<string>()
  const out: CompanyContact[] = []
  let primaryTaken = false
  for (const raw of input) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const email = typeof r.email === 'string' ? r.email.trim().toLowerCase() : ''
    if (!EMAIL_RE.test(email)) return { error: `"${String(r.email ?? '')}" is not an email address.` }
    if (seen.has(email)) return { error: `${email} is listed twice.` }
    seen.add(email)
    const isPrimary = r.isPrimary === true && !primaryTaken
    if (isPrimary) primaryTaken = true
    out.push({
      ...(typeof r.id === 'string' ? { id: r.id } : {}),
      name: text(r.name),
      email,
      title: text(r.title),
      isPrimary,
      reportsMetrics: r.reportsMetrics !== false,
    })
  }
  return { value: out }
}

/**
 * Contacts pasted as a sheet: one per line, columns split by tabs or commas, in the order
 * name, email, title (a header row is skipped). The email column is found wherever it is.
 */
export function parsePastedContacts(pasted: string): { contacts: CompanyContact[]; skipped: string[] } {
  const contacts: CompanyContact[] = []
  const skipped: string[] = []
  for (const line of pasted.split(/\r?\n/)) {
    if (!line.trim()) continue
    const cells = line.split(line.includes('\t') ? '\t' : ',').map(c => c.trim())
    const at = cells.findIndex(c => EMAIL_RE.test(c.toLowerCase()))
    if (at === -1) {
      if (!/email/i.test(line)) skipped.push(line.trim())
      continue
    }
    const rest = cells.filter((_, i) => i !== at)
    contacts.push({
      name: text(rest[0]),
      email: cells[at].toLowerCase(),
      title: text(rest[1]),
      isPrimary: false,
      reportsMetrics: true,
    })
  }
  return { contacts, skipped }
}

function fromRow(r: any): CompanyContact {
  return { id: r.id, name: r.name ?? null, email: r.email, title: r.title ?? null, isPrimary: !!r.is_primary, reportsMetrics: r.reports_metrics !== false }
}

export async function listContacts(admin: SupabaseClient, fundId: string, companyId: string): Promise<CompanyContact[]> {
  const { data, error } = await (admin as any).from('company_contacts')
    .select('id, name, email, title, is_primary, reports_metrics, created_at')
    .eq('fund_id', fundId).eq('company_id', companyId)
    .order('is_primary', { ascending: false }).order('created_at')
  if (error) throw new Error(`Could not read contacts: ${error.message}`)
  return (data ?? []).map(fromRow)
}

/** Contacts for many companies at once, keyed by company id. */
export async function contactsByCompany(admin: SupabaseClient, fundId: string, companyIds: string[]): Promise<Map<string, CompanyContact[]>> {
  const out = new Map<string, CompanyContact[]>()
  if (companyIds.length === 0) return out
  const { data, error } = await (admin as any).from('company_contacts')
    .select('id, company_id, name, email, title, is_primary, reports_metrics, created_at')
    .eq('fund_id', fundId).in('company_id', companyIds)
    .order('is_primary', { ascending: false }).order('created_at')
  if (error) throw new Error(`Could not read contacts: ${error.message}`)
  for (const r of data ?? []) {
    const list = out.get(r.company_id) ?? []
    list.push(fromRow(r))
    out.set(r.company_id, list)
  }
  return out
}

/**
 * Replace a company's contacts with `next` (already parsed). Contacts are matched by email, so an
 * edit keeps the row; ones left out are removed. The reporting list on the company follows.
 */
export async function saveContacts(admin: SupabaseClient, fundId: string, companyId: string, next: CompanyContact[]): Promise<CompanyContact[]> {
  const db = admin as any
  const { data: company, error: cErr } = await db.from('companies').select('id, holding_type').eq('id', companyId).eq('fund_id', fundId).maybeSingle()
  if (cErr) throw new Error(cErr.message)
  if (!company) throw new Error('Company not found.')

  const current = await listContacts(admin, fundId, companyId)
  const keep = new Set(next.map(c => c.email))
  const gone = current.filter(c => !keep.has(c.email)).map(c => c.id!).filter(Boolean)
  if (gone.length) {
    const { error } = await db.from('company_contacts').delete().eq('fund_id', fundId).in('id', gone)
    if (error) throw new Error(`Could not remove contacts: ${error.message}`)
  }
  // Clear the primary flag first, so moving it from one contact to another never has two.
  if (next.some(c => c.isPrimary)) {
    await db.from('company_contacts').update({ is_primary: false }).eq('fund_id', fundId).eq('company_id', companyId).eq('is_primary', true)
  }
  if (next.length) {
    const now = new Date().toISOString()
    const { error } = await db.from('company_contacts').upsert(
      next.map(c => ({
        fund_id: fundId,
        company_id: companyId,
        email: c.email,
        name: c.name,
        title: c.title,
        is_primary: c.isPrimary,
        reports_metrics: c.reportsMetrics,
        updated_at: now,
      })),
      { onConflict: 'company_id,email' },
    )
    if (error) throw new Error(`Could not save contacts: ${error.message}`)
  }
  return listContacts(admin, fundId, companyId)
}
