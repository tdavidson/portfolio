// Recording e-K-1 consent on the fund's side, and furnishing a package's K-1s. Shared by
// api/accounting/k1-deliveries (POST) and the record_k_one_consent / deliver_k_one tools, so both
// doors write the same rows. The caller has already checked the grant and that the partner is in
// its LP scope.

import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_CONSENT_DISCLOSURE, activeConsent } from '@/lib/tax/delivery'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'

// A document id arriving in a request body belongs to whoever sent it until proven otherwise.
// lp_documents is cross-fund, so an unchecked id would attach another fund's file to this fund's
// consent record — the same hole the tax-forms route closes on its own `documentId`.
async function resolveFundDocument(admin: SupabaseClient, fundId: string, raw: unknown): Promise<Outcome<string | null>> {
  if (typeof raw !== 'string' || !raw) return done(null)
  const { data } = await (admin as any).from('lp_documents').select('id').eq('fund_id', fundId).eq('id', raw).maybeSingle()
  if (!data) return fail(400, 'Unknown document for this fund')
  return done(raw)
}

/**
 * body.action: 'consent' (record a consent the partner gave), 'withdraw' (record its withdrawal),
 * or 'deliver' (furnish one partner's K-1 from an issued package by portal, email or paper).
 */
export async function writeK1Delivery(admin: SupabaseClient, fundId: string, userId: string, lpEntityId: string, body: any): Promise<Outcome<any>> {
  const { data: entity } = await (admin as any).from('lp_entities').select('id').eq('fund_id', fundId).eq('id', lpEntityId).maybeSingle()
  if (!entity) return fail(400, 'Unknown partner for this fund')

  // Recording a consent the partner gave. The disclosure is stored VERBATIM rather than by
  // reference, so the text agreed to cannot be edited afterwards.
  //
  // THIS IS THE GP-RECORDED PATH, and it is recorded as such. The manager is entering a consent
  // the partner gave somewhere else — on a signed form, in a reply to an email — so the trail is
  // that document. It is NOT this request's IP and user agent: those are the manager's, sitting
  // in the admin UI, and storing them as the partner's consent trail would fabricate the one
  // thing the record exists to attest. When the LP portal grows a self-serve consent screen, it
  // writes `source: 'lp_portal'` with the partner's own account id, and only then do the headers
  // mean what the columns say.
  if (body?.action === 'consent') {
    const doc = await resolveFundDocument(admin, fundId, body?.evidenceDocumentId)
    if (!doc.ok) return doc
    const evidenceDocumentId = doc.value

    const { data, error } = await (admin as any)
      .from('k1_delivery_consents')
      .insert({
        fund_id: fundId,
        lp_entity_id: lpEntityId,
        status: 'granted',
        source: 'gp_recorded',
        disclosure_text: typeof body?.disclosureText === 'string' && body.disclosureText.trim()
          ? body.disclosureText
          : DEFAULT_CONSENT_DISCLOSURE,
        format_description: typeof body?.formatDescription === 'string' ? body.formatDescription : 'PDF',
        // The date the partner consented, which is not always today — a form signed last month
        // was consented to last month, and the delivery record has to be able to say so.
        ...(typeof body?.consentedAt === 'string' && body.consentedAt
          ? { consented_at: body.consentedAt }
          : {}),
        evidence_document_id: evidenceDocumentId,
        evidence_note: typeof body?.evidenceNote === 'string' ? body.evidenceNote.slice(0, 2000) : null,
      })
      .select('*')
      .single()
    if (error) return dbFail(error, 'k1-consent')
    return done(data)
  }

  if (body?.action === 'withdraw') {
    const doc = await resolveFundDocument(admin, fundId, body?.evidenceDocumentId)
    if (!doc.ok) return doc
    const evidenceDocumentId = doc.value

    const { data, error } = await (admin as any)
      .from('k1_delivery_consents')
      .insert({
        fund_id: fundId,
        lp_entity_id: lpEntityId,
        status: 'withdrawn',
        source: 'gp_recorded',
        // A withdrawal records the disclosure that was in force when it was withdrawn, so the
        // row is self-describing rather than pointing at whatever the current text happens to be.
        disclosure_text: typeof body?.disclosureText === 'string' ? body.disclosureText : DEFAULT_CONSENT_DISCLOSURE,
        withdrawn_at: new Date().toISOString(),
        evidence_document_id: evidenceDocumentId,
        evidence_note: typeof body?.evidenceNote === 'string' ? body.evidenceNote.slice(0, 2000) : null,
      })
      .select('*')
      .single()
    if (error) return dbFail(error, 'k1-consent-withdraw')
    return done(data)
  }

  if (body?.action === 'deliver') {
    const packageId = typeof body?.packageId === 'string' ? body.packageId : ''
    if (!packageId) return fail(400, 'packageId is required')

    const { data: pkg } = await (admin as any)
      .from('k1_packages')
      .select('id, status')
      .eq('fund_id', fundId)
      .eq('id', packageId)
      .maybeSingle()
    if (!pkg) return fail(404, 'Package not found')
    // A draft has not been issued. Furnishing one would tell a partner a figure that is still
    // free to change under them.
    if ((pkg as any).status === 'draft') {
      return fail(409, 'This package is still a draft. Issue it before furnishing K-1s.')
    }

    const method = ['portal', 'email', 'paper'].includes(body?.method) ? body.method : 'portal'

    let consentId: string | null = null
    if (method !== 'paper') {
      const { data: consents } = await (admin as any)
        .from('k1_delivery_consents')
        .select('id, lp_entity_id, status, consented_at')
        .eq('fund_id', fundId)
        .eq('lp_entity_id', lpEntityId)
      const active = activeConsent(
        ((consents as any[]) ?? []).map(c => ({
          id: c.id,
          lpEntityId: c.lp_entity_id,
          status: c.status,
          consentedAt: c.consented_at,
        })),
      )
      // The database refuses this too; catching it here gives the caller the reason and the
      // remedy rather than a constraint violation.
      if (!active) {
        return fail(409,
          'This partner has not consented to electronic delivery. Record their consent, or ' +
          'deliver on paper — a K-1 furnished electronically without consent counts as not furnished.',
        )
      }
      consentId = active.id
    }

    const { data, error } = await (admin as any)
      .from('k1_deliveries')
      .upsert(
        {
          fund_id: fundId,
          package_id: packageId,
          lp_entity_id: lpEntityId,
          method,
          consent_id: consentId,
          delivered_at: new Date().toISOString(),
          delivered_by: userId,
          notes: typeof body?.notes === 'string' ? body.notes.slice(0, 2000) : null,
        },
        { onConflict: 'package_id,lp_entity_id' },
      )
      .select('*')
      .single()
    if (error) return dbFail(error, 'k1-deliver')
    return done(data)
  }

  return fail(400, "action must be 'consent', 'withdraw' or 'deliver'")
}
