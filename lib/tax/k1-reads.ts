// Reads behind the Tax page's K-1 views, shared by the web routes and the MCP tax tools
// (lib/agent/tax-tools.ts), so both doors return the same thing:
//
//   loadTaxFormStanding  → api/accounting/tax-forms (GET)
//   loadStateWorklist    → api/accounting/state-worklist (GET)
//   loadK1DeliveryPlan   → api/accounting/k1-deliveries (GET)
//   listK1Packages       → api/accounting/k1-packages (GET)
//
// Each takes what the caller may see (entity ids, or a vehicle check) and never decides access
// itself: the route and the tool have already gated the call.

import type { SupabaseClient } from '@supabase/supabase-js'
import { compareLegalName, currentForm, partnerFormStatus, type TaxFormRecord } from '@/lib/tax/forms'
import { buildStateWorklist, summarizeWorklist, type PartnerStateRow } from '@/lib/tax/state-worklist'
import { incomeTotal, emptyLines, type K1Category } from '@/lib/accounting/k1-allocation'
import { DEFAULT_CONSENT_DISCLOSURE, planDelivery, type ConsentRecord } from '@/lib/tax/delivery'
import { lpVisible } from '@/lib/access/lp-scope'

const NO_ID = '00000000-0000-0000-0000-000000000000'

/** A read the database refused. The route turns it into its usual 500; a tool reports it. */
export class TaxReadError extends Error {}

async function entityNames(admin: SupabaseClient, fundId: string, ids: string[]): Promise<Map<string, string>> {
  const { data } = await (admin as any)
    .from('lp_entities')
    .select('id, entity_name')
    .eq('fund_id', fundId)
    .in('id', ids.length > 0 ? ids : [NO_ID])
  return new Map(((data as any[]) ?? []).map(e => [e.id as string, e.entity_name as string]))
}

/**
 * Every partner's tax form standing (W-9 for a US person, the W-8 series for everyone else) as of a
 * date, so the gaps are visible before a K-1 run. `visibleEntityIds` null = every LP in the fund.
 */
export async function loadTaxFormStanding(
  admin: SupabaseClient,
  fundId: string,
  visibleEntityIds: string[] | null,
  asOf: string,
) {
  const [{ data: allEntities }, { data: forms, error }] = await Promise.all([
    (admin as any).from('lp_entities').select('id, entity_name, investor_id').eq('fund_id', fundId),
    (admin as any)
      .from('lp_tax_forms')
      .select('id, lp_entity_id, form_type, tin_type, tin_last4, legal_name, tax_classification, country, state, treaty_claimed, subject_to_backup_withholding, signed_date, expires_on, document_id, notes')
      .eq('fund_id', fundId),
  ])
  if (error) throw new TaxReadError(error.message)
  const entities = ((allEntities as any[]) ?? []).filter(e => lpVisible(visibleEntityIds, e.id))

  const byEntity = new Map<string, any[]>()
  for (const f of ((forms as any[]) ?? [])) {
    const list = byEntity.get(f.lp_entity_id) ?? []
    list.push(f)
    byEntity.set(f.lp_entity_id, list)
  }

  const partners = entities.map(e => {
    const rows = byEntity.get(e.id) ?? []
    const records: TaxFormRecord[] = rows.map(r => ({
      formType: r.form_type,
      signedDate: r.signed_date,
      expiresOn: r.expires_on,
      subjectToBackupWithholding: r.subject_to_backup_withholding,
    }))
    // The link between a form and a partner is an attachment someone made from a dropdown, and
    // the identifying number is deliberately not stored — so the legal name on the form is the
    // check that it landed on the right person. Reported, not enforced: an individual's form
    // legitimately carries their own name while the partner record carries their trust.
    const current = currentForm(rows.map((r, i) => ({
      formType: r.form_type,
      signedDate: r.signed_date,
      expiresOn: r.expires_on,
      legalName: r.legal_name as string | null,
      index: i,
    })))
    return {
      lpEntityId: e.id as string,
      name: e.entity_name as string,
      // The investor behind the partner, so a signed form uploaded from the tax page can be filed
      // as that investor's document rather than a fund-wide one every LP would see.
      investorId: (e.investor_id as string | null) ?? null,
      status: partnerFormStatus(e.id, records, asOf),
      nameMatch: compareLegalName(current?.legalName, e.entity_name),
      forms: rows,
    }
  })

  return {
    asOf,
    partners,
    // The count a K-1 run has to clear.
    blocked: partners.filter(p => p.status.blocker).length,
    // Forms whose name disagrees with the partner they are filed against. Not blockers.
    nameMismatches: partners.filter(p => p.nameMatch === 'differs').length,
  }
}

/** One package's id, year, version and status, or null when it is not this fund's. */
export async function k1PackageRow(admin: SupabaseClient, fundId: string, packageId: string) {
  const { data } = await (admin as any)
    .from('k1_packages')
    .select('id, vehicle_id, tax_year, version, status')
    .eq('fund_id', fundId)
    .eq('id', packageId)
    .maybeSingle()
  return (data as { id: string; vehicle_id: string | null; tax_year: number; version: number; status: string } | null) ?? null
}

/**
 * Which states a package's partners are in and how much was allocated to each. A worklist, not an
 * answer: composite-return and withholding rules differ by state and change yearly, so this reports
 * what the books know and leaves the rules to whoever applies them.
 */
export async function loadStateWorklist(admin: SupabaseClient, fundId: string, pkg: { id: string; tax_year: number; version: number }) {
  const packageId = pkg.id
  const [{ data: partnerRows }, { data: lineRows }, { data: forms }, { data: profile }] = await Promise.all([
    (admin as any).from('k1_partners').select('lp_entity_id').eq('fund_id', fundId).eq('package_id', packageId),
    (admin as any).from('k1_lines').select('lp_entity_id, category, amount').eq('fund_id', fundId).eq('package_id', packageId),
    (admin as any).from('lp_tax_forms').select('lp_entity_id, form_type, signed_date, expires_on, state, country').eq('fund_id', fundId),
    (admin as any).from('fund_compliance_profile').select('*').eq('fund_id', fundId).maybeSingle(),
  ])

  const entityIds = ((partnerRows as any[]) ?? []).map(p => p.lp_entity_id as string)
  const nameById = await entityNames(admin, fundId, entityIds)

  // Allocated income per partner, from the package's own lines — the same figure the K-1 shows.
  const linesByEntity = new Map<string, Record<K1Category, number>>()
  for (const l of ((lineRows as any[]) ?? [])) {
    const cur = linesByEntity.get(l.lp_entity_id) ?? emptyLines()
    cur[l.category as K1Category] = Number(l.amount)
    linesByEntity.set(l.lp_entity_id, cur)
  }

  const formsByEntity = new Map<string, any[]>()
  for (const f of ((forms as any[]) ?? [])) {
    const list = formsByEntity.get(f.lp_entity_id) ?? []
    list.push(f)
    formsByEntity.set(f.lp_entity_id, list)
  }

  const rows: PartnerStateRow[] = entityIds.map(id => {
    const records: (TaxFormRecord & { row: any })[] = (formsByEntity.get(id) ?? []).map(r => ({
      formType: r.form_type,
      signedDate: r.signed_date,
      expiresOn: r.expires_on,
      row: r,
    }))
    const cf = currentForm(records)
    return {
      lpEntityId: id,
      name: nameById.get(id) ?? id,
      state: cf?.row?.state ?? null,
      country: cf?.row?.country ?? null,
      allocatedIncome: incomeTotal(linesByEntity.get(id) ?? emptyLines()),
    }
  })

  // The fund's own state, when the compliance profile records one. Absent, nothing is marked
  // nonresident rather than guessing.
  const homeState = (profile as any)?.state ?? null
  const worklist = buildStateWorklist(rows, homeState)
  return { packageId, taxYear: pkg.tax_year, version: pkg.version, ...worklist, summary: summarizeWorklist(worklist) }
}

/**
 * Furnishing a package's K-1s: who gets it electronically, who is on paper and why, who already has
 * it. The paper list is the deliverable rather than an error state.
 */
export async function loadK1DeliveryPlan(
  admin: SupabaseClient,
  fundId: string,
  pkg: { id: string; status: string; tax_year: number; version: number },
) {
  const packageId = pkg.id
  const [{ data: partnerRows }, { data: consents }, { data: deliveries }] = await Promise.all([
    (admin as any).from('k1_partners').select('lp_entity_id').eq('fund_id', fundId).eq('package_id', packageId),
    (admin as any).from('k1_delivery_consents').select('id, lp_entity_id, status, consented_at').eq('fund_id', fundId),
    (admin as any).from('k1_deliveries').select('lp_entity_id, method, delivered_at, first_accessed_at').eq('fund_id', fundId).eq('package_id', packageId),
  ])
  const entityIds = ((partnerRows as any[]) ?? []).map(p => p.lp_entity_id as string)
  const nameById = await entityNames(admin, fundId, entityIds)

  const plan = planDelivery({
    partners: entityIds.map(id => ({ lpEntityId: id, name: nameById.get(id) ?? id })),
    consents: ((consents as any[]) ?? []).map(c => ({
      id: c.id,
      lpEntityId: c.lp_entity_id,
      status: c.status,
      consentedAt: c.consented_at,
    })) as ConsentRecord[],
    delivered: new Set(((deliveries as any[]) ?? []).map(d => d.lp_entity_id as string)),
  })

  return {
    packageId,
    packageStatus: pkg.status,
    taxYear: pkg.tax_year,
    version: pkg.version,
    ...plan,
    deliveries: deliveries ?? [],
    disclosure: DEFAULT_CONSENT_DISCLOSURE,
  }
}

/** The fund's K-1 packages, newest year and version first, kept to the vehicles `visible` passes. */
export async function listK1Packages(admin: SupabaseClient, fundId: string, visible: (vehicleId: string | null) => boolean) {
  const { data, error } = await (admin as any)
    .from('k1_packages')
    .select('id, vehicle_id, tax_year, version, status, finalized_at, created_at, warnings')
    .eq('fund_id', fundId)
    .order('tax_year', { ascending: false })
    .order('version', { ascending: false })
    .limit(200)
  if (error) throw new TaxReadError(error.message)
  return ((data as any[]) ?? []).filter(p => visible(p.vehicle_id ?? null))
}

/** One package with its partners and lines. */
export async function loadK1PackageDetail(admin: SupabaseClient, fundId: string, packageId: string) {
  const [{ data: pkg }, { data: partners }, { data: lines }] = await Promise.all([
    (admin as any).from('k1_packages').select('*').eq('fund_id', fundId).eq('id', packageId).maybeSingle(),
    (admin as any).from('k1_partners').select('*').eq('fund_id', fundId).eq('package_id', packageId),
    (admin as any).from('k1_lines').select('*').eq('fund_id', fundId).eq('package_id', packageId),
  ])
  return pkg ? { package: pkg, partners: partners ?? [], lines: lines ?? [] } : null
}
