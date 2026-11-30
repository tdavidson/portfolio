// Rendering, storing and sharing capital account statements: one PDF per partner, filed in the
// `lp-documents` bucket and shared with that partner's LP investor so it appears in their portal.
//
// Imported only by routes that ship Chromium (lib/pdf-routes.mjs): the Statements page's publish
// route, the browser's approve route and app/api/agent/call-notices/publish (a chat's approved
// publish_lp_statements). The request and the closed-period check live in
// lp-statement-publish-review.ts.
//
// The PDF is STORED, not re-rendered on demand: a capital statement is a point-in-time record, and
// re-rendering it from the ledger would silently change a statement an LP already has if a period
// were later reopened or an entry amended.

import type { SupabaseClient } from '@supabase/supabase-js'
import { recordAudit } from '@/lib/audit/events'
import { vehicleIdByName } from './vehicle-id'
import { generateLpStatementPdf } from './lp-statement-pdf'
import { lpCapitalSummary } from './capital-calls'
import { runPool } from '@/lib/async-pool'
import { BASIS_LABELS, type StatementBasis } from './statement-basis'
import type { StatementPeriod } from './statement-period'
import { done, fail, type Outcome } from '@/lib/service-outcome'

export interface PublishedStatement { lpEntityId: string; name: string; documentId: string; shared: boolean }

export async function publishLpStatements(
  admin: SupabaseClient,
  ctx: { fundId: string; group: string; userId: string },
  opts: { period: StatementPeriod; basis: StatementBasis; lpEntityIds?: string[] | null; force?: boolean },
): Promise<Outcome<{ period: StatementPeriod; basis: StatementBasis; published: PublishedStatement[]; errors: string[]; count: number }>> {
  const { fundId, group, userId } = ctx
  const { period, basis } = opts

  if (opts.force) {
    // An interim statement is a deliberate choice, recorded with who asked.
    await recordAudit(admin, {
      fundId, vehicleId: await vehicleIdByName(admin, fundId, group), actorId: userId, action: 'lp_statement.force_publish', subjectType: 'lp_statement',
      reason: 'Interim statement published before the period was closed and approved (force).',
      details: { start: period.start ?? null, end: period.end ?? null, lpEntityIds: opts.lpEntityIds?.length ? opts.lpEntityIds : 'all' },
    })
  }

  // Default to every partner in the vehicle.
  const summary = await lpCapitalSummary(admin, fundId, group)
  const requested = opts.lpEntityIds ?? []
  const targets = requested.length > 0 ? summary.filter(r => requested.includes(r.lpEntityId)) : summary
  if (targets.length === 0) return fail(400, 'No partners in this vehicle')

  // lpStatement is keyed by lp_entity_id; every share table is keyed by lp_investor_id.
  // lp_entities.investor_id is the hop between them.
  const { data: entityRows } = await admin
    .from('lp_entities' as any)
    .select('id, investor_id')
    .eq('fund_id', fundId)
    .in('id', targets.map(t => t.lpEntityId))
  const investorByEntity = new Map<string, string | null>(
    ((entityRows as any[]) ?? []).map(e => [e.id as string, (e.investor_id ?? null) as string | null])
  )

  const published: PublishedStatement[] = []
  const errors: string[] = []

  await runPool(targets, 3, async target => {
    try {
      const result = await generateLpStatementPdf(admin, { fundId, group, lpEntityId: target.lpEntityId, period, basis })
      if (!result) { errors.push(`${target.name}: could not build the statement`); return }
      // Left out of a cost or contributions-only publish: on administrator snapshots, fair value only.
      if ('error' in result) { errors.push(`${target.name}: not published on this basis. ${result.error}`); return }

      const safeName = result.fileName.replace(/[^a-zA-Z0-9 ._-]/g, '_')
      const storagePath = `${fundId}/${Date.now()}_${safeName}`
      const { error: upErr } = await admin.storage
        .from('lp-documents')
        .upload(storagePath, result.pdf, { contentType: 'application/pdf', upsert: false })
      if (upErr) { errors.push(`${target.name}: upload failed — ${upErr.message}`); return }

      const investorId = investorByEntity.get(target.lpEntityId) ?? null
      const { data: doc, error: docErr } = await admin
        .from('lp_documents' as any)
        .insert({
          fund_id: fundId,
          // The basis is in the title so the portal and the GP can tell the versions apart.
          title: `Capital Account Statement — ${period.label}${basis === 'fair_value' ? '' : ` (${BASIS_LABELS[basis]})`}`,
          file_name: result.fileName,
          storage_path: storagePath,
          mime_type: 'application/pdf',
          size_bytes: result.pdf.length,
          // Investor-scoped: a capital statement is for exactly one partner.
          scope: 'investor',
          vehicle: group,
          category: 'Capital Account Statement',
          doc_date: period.end,
          uploaded_by: userId,
        })
        .select('id')
        .single()
      if (docErr || !doc) { errors.push(`${target.name}: ${docErr?.message ?? 'insert failed'}`); return }

      if (investorId) {
        await admin.from('lp_document_shares' as any).insert({ document_id: (doc as any).id, lp_investor_id: investorId, fund_id: fundId })
      } else {
        // Generated and stored, but nobody can see it until the entity is linked to an LP investor.
        errors.push(`${target.name}: generated, but not shared — this entity has no LP investor to share with.`)
      }
      published.push({ lpEntityId: target.lpEntityId, name: target.name, documentId: (doc as any).id, shared: !!investorId })
    } catch (e) {
      errors.push(`${target.name}: ${(e as Error).message}`)
    }
  })

  return done({ period, basis, published, errors, count: published.length })
}
