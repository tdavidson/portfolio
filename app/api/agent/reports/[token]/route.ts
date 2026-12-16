import { loadValuationSupport } from '@/lib/portfolio/valuation-support'
import { buildValuationPackForFund } from '@/lib/portfolio/valuation-support-pack'
import { NextRequest, NextResponse } from 'next/server'
import { feeInvoiceDocument } from '@/lib/accounting/fee-invoice-pdf'
import { partnershipInvoiceDocument } from '@/lib/accounting/partnership-invoice-pdf'
import { getPartnershipInvoice } from '@/lib/accounting/partnership-invoices'
import { resolveVehicleWithAccess, VehicleAccessError } from '@/lib/accounting/http-vehicle'
import { createAdminClient } from '@/lib/supabase/admin'
import { agentApiEnabled } from '@/lib/oauth/enabled'
import { hasAccess, loadAccessContext, type AccessContext } from '@/lib/access/effective'
import { canSeeVehicle } from '@/lib/access/scope'
import { entityScopeFor } from '@/lib/access/entity-scope'
import { visibleLpEntityIds } from '@/lib/access/lp-scope'
import { resolveVehicle, VehicleResolutionError } from '@/lib/accounting/vehicle-resolver'
import { customPeriod } from '@/lib/accounting/statement-period'
import { generateLpStatementPdf } from '@/lib/accounting/lp-statement-pdf'
import { isStatementBasis } from '@/lib/accounting/statement-basis'
import { generateInvestorReportPdf, generateLetterPdf, generateLiveInvestorReportPdf } from '@/lib/lp-report-pdf'
import { buildLiveReportCards } from '@/lib/lp-report-cards'
import { renderReportCardPdf, renderReportCardsZip } from '@/lib/lp-report-cards-zip'
import { isExpiredReportLink, verifyReportLink, type ReportLinkClaims } from '@/lib/agent/report-links'
import { SEND_ATTACHMENT_PURPOSE } from '@/lib/agent/remote-pdf'
import { PERFORMANCE_GROUPINGS, type PerformanceGrouping } from '@/lib/accounting/fund-performance'
import {
  DocumentBuildError, financialStatementsDocument, fundPerformanceDocument, k1Document, taxPackageDocument, type FundDocument,
} from '@/lib/reports/documents'
import { statementWorkbookDocument } from '@/lib/reports/statement-workbook-document'
import { carryRecipientIds, seesIndividualCarry } from '@/lib/access/carry-visibility'
import { listVehicles } from '@/lib/accounting/load'
import { rateLimit } from '@/lib/rate-limit'
import { withChangeSource } from '@/lib/audit/source'
import { logLpAccessEvent } from '@/lib/lp-access-log'
import { connectorPrincipal, lpConnectorEnabled } from '@/lib/portal/principal'
import { PortalError, portalLetterShare, portalStatementInvestors } from '@/lib/portal/service'
import { getLetter } from '@/lib/lp-letters/service'
import { exportLetter, LETTER_EXPORT_FORMATS, type LetterExportFormat } from '@/lib/lp-letters/export-letter'
import { renderPdf as renderTemplateDocumentPdf } from '@/lib/document-templates/pdf'
import { callNoticePreviewPdf, distributionNoticePreviewPdf } from '@/lib/accounting/notice-preview'
import { closeBundleZip, loadCloseBundle } from '@/lib/accounting/close-bundle'
import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { ForecastError } from '@/lib/forecast/service'
import { forecastWorkbookDocument } from '@/lib/forecast/workbook-document'
import { customViewDocument } from '@/lib/custom-views/document'
import { getReview } from '@/lib/statement-review/store'
import { reviewPdf } from '@/lib/statement-review/export-pdf'
import { CustomViewError } from '@/lib/custom-views/store'
import { distributionWorkbookDocument, fundNameFor, ISO_DATE } from '@/lib/accounting/distribution-review'
import { distributionPayoutDocument } from '@/lib/accounting/distribution-payouts'
import { adminOnlyDenial, HANDLER_CHECKED } from '@/lib/access/admin-only'
import { recordAudit } from '@/lib/audit/events'
import { ViewSpecError } from '@/lib/custom-views/spec'

export const runtime = 'nodejs'
// 300 for a ZIP of a whole fund's report cards (lp_report_cards); every other document takes far less.
export const maxDuration = 300

/**
 * GET /api/agent/reports/<token> — the document behind a link an assistant handed over
 * (`lp_statement_pdf`, `lp_report_card_pdf`, the `*_pdf` document tools; lib/agent/report-links.ts).
 *
 * The token only says WHO asked for WHAT, and that it was this deployment that issued it. Every
 * check is made again here, live, as if the member were asking now: still a member, agent access
 * still on, the LP capital grant, the vehicle and the LP within their entities. A link outlives
 * none of those. Every refusal is the same 404, so a link reveals nothing about why. The one exception
 * is expiry (410), which the token already states to anyone who reads it.
 */
export async function GET(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const claims = verifyReportLink(token)
  if (!claims) return isExpiredReportLink(token) ? expired() : notFound()

  // A link minted for an email attachment (lib/agent/remote-pdf.ts) is fetched once per recipient by
  // this deployment, not clicked by a person: a send to forty LPs is forty renders in a minute. Its
  // own bucket, so a send neither trips the click limit nor spends it. The purpose is in the signed
  // claims, so only this deployment can mint one.
  const forSend = claims.args.for === SEND_ATTACHMENT_PURPOSE
  const limited = await rateLimit(forSend
    ? { key: `agent-report-send:${claims.userId}`, limit: 300, windowSeconds: 60 }
    : { key: `agent-report:${claims.userId}`, limit: 30, windowSeconds: 60 })
  if (limited) return limited

  const admin = createAdminClient()
  // The investor connector's link: an LP's own statement. Re-checked as an investor, never as a
  // fund member, and recorded in the LP access log as a download through MCP.
  if (claims.kind === 'portal_statement') return withChangeSource('mcp', () => portalStatement(admin, claims.fundId, claims.userId))
  if (claims.kind === 'portal_letter') return withChangeSource('mcp', () => portalLetterDocument(admin, claims.fundId, claims.userId, String(claims.args.letter ?? '')))

  const { data: membership } = await admin
    .from('fund_members')
    .select('role')
    .eq('fund_id', claims.fundId)
    .eq('user_id', claims.userId)
    .maybeSingle()
  if (!membership) return notFound()
  if (!(await agentApiEnabled(admin, claims.fundId))) return notFound()

  const access = await loadAccessContext(admin, claims.fundId, claims.userId, (membership as { role: string }).role)
  if (claims.kind !== 'lp_statement' && claims.kind !== 'lp_report_card' && claims.kind !== 'lp_report_cards') return fundDocument(admin, claims, access)
  if (!hasAccess(access, 'lp_capital', 'read')) return notFound()
  const scope = await entityScopeFor(admin, access)
  if (claims.kind === 'lp_report_cards') return reportCardsZip(admin, claims, access, scope.vehicleNames)

  let result: { pdf: Buffer; fileName: string } | null = null
  try {
    if (claims.kind === 'lp_statement') {
      const a = claims.args as Record<string, string | null>
      // Throws for a vehicle outside the member's entities.
      const group = await resolveVehicle(admin, claims.fundId, a.vehicle ?? undefined, { access })
      const visible = await visibleLpEntityIds(admin, scope)
      if (!a.lp || (visible !== null && !visible.includes(a.lp))) return notFound()
      // A carry recipient's statement is what they earn: GP economics.
      if (!seesIndividualCarry(access) && (await carryRecipientIds(admin, claims.fundId, group)).has(a.lp)) return notFound()
      // The dates and label as resolved when the link was made, so "last quarter" cannot become a
      // different quarter between the conversation and the click.
      const period = { ...customPeriod(a.start, a.end), ...(a.label ? { label: a.label } : {}) }
      // The basis resolved when the link was made; a link from before bases existed is fair value.
      const pdf = await generateLpStatementPdf(admin, { fundId: claims.fundId, group, lpEntityId: a.lp, period, basis: isStatementBasis(a.basis) ? a.basis : 'fair_value' })
      // lp_statement_pdf refuses an unavailable basis before issuing a link; should the partner's
      // evidence change before the click, say why rather than a bare not-found.
      if (pdf && 'error' in pdf) return NextResponse.json({ error: pdf.error }, { status: 400 })
      result = pdf
    } else {
      const investor = claims.args.investor
      if (typeof investor !== 'string') return notFound()
      // A member who sees some entities gets those, never the investor's whole position; and,
      // without gp_economics, none of the positions on which the investor receives carry.
      let omit: Map<string, Set<string>> | undefined
      if (!seesIndividualCarry(access)) {
        // null = every vehicle (not none): the recipients of each one the fund has.
        const groups = scope.vehicleNames === null ? await listVehicles(admin, claims.fundId) : scope.vehicleNames
        omit = new Map(await Promise.all(groups.map(async g => [g, await carryRecipientIds(admin, claims.fundId, g)] as [string, Set<string>])))
      }
      // The card /lps/cards/<investor> shows: an investor grouped under a parent gives the
      // parent's card, with every investor in the group (lib/lp-report-cards).
      const groups = scope.vehicleNames
      // The date resolved when the link was made; a link without one is current figures.
      const asOf = typeof claims.args.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(claims.args.as_of) ? claims.args.as_of : undefined
      const built = await buildLiveReportCards(admin, claims.fundId, {
        asOf,
        investorIds: [investor],
        selectRows: groups === null ? undefined : rows => rows.filter(r => groups.includes(r.portfolio_group)),
        ...(omit ? { omit } : {}),
        // Connected funds only for a member who sees every entity, as before.
        includeConnected: groups === null,
        omitConnectedCarry: !!omit,
      })
      result = built.cards[0] ? await renderReportCardPdf(admin, claims.fundId, built.cards[0]) : null
    }
  } catch (e) {
    // NOT notFound(). Every check above has passed by now, so saying so reveals nothing — and
    // answering a render failure with "this link has expired" sent the last one hunting for an
    // expiry problem while Chromium was missing from the function (lib/pdf-routes.mjs).
    // The one throw that IS a refusal: resolveVehicle, for a vehicle outside the member's entities.
    if (e instanceof VehicleResolutionError) return notFound()
    console.error('[agent/reports]', claims.kind, e)
    return NextResponse.json({ error: 'This document could not be generated. Try again, or ask for a new link.' }, { status: 500 })
  }
  if (!result) return notFound()

  return documentResponse({ body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' })
}

/**
 * Many investors' live report cards, one PDF each in a ZIP (lp_report_cards_zip). Each card is the
 * one lp_report_card gives: the member's entities only, and without gp_economics none of the
 * positions on which the investor receives carry. The fund's report is built once for the batch
 * (lib/lp-report-cards). `investors` null = every investor the member can see now.
 */
async function reportCardsZip(admin: ReturnType<typeof createAdminClient>, claims: ReportLinkClaims, access: AccessContext, groups: string[] | null) {
  const { fundId } = claims
  const many = claims.args.investors
  const investorIds = Array.isArray(many) ? Array.from(new Set(many.map(String))) : null
  if (investorIds && investorIds.length === 0) return notFound()
  if (investorIds) {
    const { data: invs } = await (admin as any).from('lp_investors').select('id').eq('fund_id', fundId).in('id', investorIds)
    if (((invs ?? []) as unknown[]).length !== investorIds.length) return notFound()
  }
  const asOf = typeof claims.args.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(claims.args.as_of) ? claims.args.as_of : undefined
  try {
    let omit: Map<string, Set<string>> | undefined
    if (!seesIndividualCarry(access)) {
      const vehicles = groups === null ? await listVehicles(admin, fundId) : groups
      omit = new Map(await Promise.all(vehicles.map(async g => [g, await carryRecipientIds(admin, fundId, g)] as [string, Set<string>])))
    }
    const built = await buildLiveReportCards(admin, fundId, {
      asOf,
      investorIds,
      selectRows: groups === null ? undefined : rows => rows.filter(r => groups.includes(r.portfolio_group)),
      ...(omit ? { omit } : {}),
      // Connected funds only for a member who sees every entity, as the single card.
      includeConnected: groups === null,
      omitConnectedCarry: !!omit,
    })
    if (built.cards.length === 0) return notFound()
    const label = `LP Report${asOf ? ` ${asOf}` : ''}`
    const { zip, count } = await renderReportCardsZip(admin, fundId, built.cards, { fileSuffix: label })
    if (count === 0) return notFound()
    return documentResponse({ body: zip, fileName: `${label} - Individual PDFs.zip`, contentType: 'application/zip' })
  } catch (e) {
    console.error('[agent/reports]', claims.kind, e)
    return NextResponse.json({ error: 'These documents could not be generated. Try again, or ask for a new link.' }, { status: 500 })
  }
}

/**
 * The fund's own documents (lib/reports/documents.ts). Each is gated here exactly as its web route
 * is gated (lib/access/route-domains.ts, plus the checks that route makes in its handler), so a link
 * can hand over nothing the member could not download from the app right now.
 */
async function fundDocument(admin: ReturnType<typeof createAdminClient>, claims: ReportLinkClaims, access: AccessContext) {
  const { fundId } = claims
  const a = claims.args as Record<string, string | null>
  let doc: FundDocument | null = null
  try {
    switch (claims.kind) {
      // /api/accounting/fund-performance/pdf — accounting.
      case 'fund_performance': {
        if (!hasAccess(access, 'accounting', 'read')) return notFound()
        const grouping = a.group_by as PerformanceGrouping
        if (!a.as_of || !PERFORMANCE_GROUPINGS.includes(grouping)) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        doc = await fundPerformanceDocument(admin, fundId, group, a.as_of, grouping)
        break
      }
      // /api/accounting/statements/pdf — accounting. The dates as resolved when the link was made.
      case 'financial_statements': {
        if (!hasAccess(access, 'accounting', 'read')) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const sp = new URLSearchParams()
        for (const k of ['start', 'end', 'compare', 'basis'] as const) if (a[k]) sp.set(k, a[k] as string)
        doc = await financialStatementsDocument(admin, fundId, group, sp)
        break
      }
      // /api/accounting/statements/export — accounting. The same query as financial_statements.
      case 'statement_workbook': {
        if (!hasAccess(access, 'accounting', 'read')) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const sp = new URLSearchParams()
        for (const k of ['start', 'end', 'compare', 'basis'] as const) if (a[k]) sp.set(k, a[k] as string)
        doc = await statementWorkbookDocument(admin, fundId, group, sp)
        break
      }
      // /api/accounting/tax-package — accounting; the K-1 workbook only for a caller who may read K-1s.
      case 'tax_package': {
        if (!hasAccess(access, 'accounting', 'read')) return notFound()
        const year = Number(a.year)
        if (!Number.isInteger(year)) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const includeK1 = hasAccess(access, 'gp_economics', 'read') && hasAccess(access, 'lp_capital', 'read')
        doc = await taxPackageDocument(admin, fundId, group, year, { includeK1 })
        break
      }
      // /api/accounting/k1-packages/pdf — tax (tax_reporting), the carry, and the package's entity.
      case 'k1': {
        if (!hasAccess(access, 'tax', 'read', 'tax_reporting') || !hasAccess(access, 'gp_economics', 'read')) return notFound()
        if (!a.package || !a.lp) return notFound()
        const { data: pkg } = await (admin as any).from('k1_packages').select('vehicle_id').eq('id', a.package).eq('fund_id', fundId).maybeSingle()
        if (!pkg || !canSeeVehicle(access, (pkg as any).vehicle_id ?? null)) return notFound()
        doc = await k1Document(admin, fundId, a.package, a.lp)
        break
      }
      // /api/lps/preview/snapshot/[id]/pdf — lp_capital (lp_portal), and every entity: the report
      // shows the investor everything they hold. `investor` is one investor's (lp_snapshot's link);
      // `investors` is one email recipient's investors together, as the send route renders them
      // (lib/agent/remote-pdf.ts). Every one must be the fund's.
      case 'lp_snapshot': {
        if (!hasAccess(access, 'lp_capital', 'read', 'lp_portal') || !canSeeVehicle(access, null)) return notFound()
        const many = claims.args.investors
        const investorIds = Array.isArray(many) ? Array.from(new Set(many.map(String))) : a.investor ? [a.investor] : []
        if (!a.snapshot || investorIds.length === 0) return notFound()
        const { data: invs } = await (admin as any).from('lp_investors').select('id').eq('fund_id', fundId).in('id', investorIds)
        if (((invs ?? []) as unknown[]).length !== investorIds.length) return notFound()
        const result = await generateInvestorReportPdf(admin, { fundId, snapshotId: a.snapshot, investorIds })
        doc = result ? { body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' } : null
        break
      }
      // An LP letter, as the fund sees it — lp_relations (lp_letters), and the letter's entity.
      case 'lp_letter': {
        if (!hasAccess(access, 'lp_relations', 'read', 'lp_letters')) return notFound()
        const scope = await entityScopeFor(admin, access)
        const letter = await getLetter(admin, fundId, scope.vehicleNames, a.letter ?? '')
        if (!letter.ok || !letter.value || letter.value.status === 'generating') return notFound()
        // lp_letter_export's links name a format; lp_letter_pdf's don't, and are the PDF.
        if (a.format && a.format !== 'pdf') {
          if (!LETTER_EXPORT_FORMATS.includes(a.format as LetterExportFormat)) return notFound()
          doc = await exportLetter(admin, fundId, letter.value, a.format as LetterExportFormat)
          break
        }
        const result = await generateLetterPdf(admin, { fundId, letterId: letter.value.id })
        doc = result ? { body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' } : null
        break
      }
      // A document filled from one of the fund's own templates (document_generate) — an LP letter, so
      // lp_relations (lp_letters). It prints the render stored when it was generated.
      case 'template_document': {
        if (!hasAccess(access, 'lp_relations', 'read', 'lp_letters')) return notFound()
        if (!a.render) return notFound()
        const result = await renderTemplateDocumentPdf(admin, fundId, a.render)
        doc = result ? { body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' } : null
        break
      }
      // /api/accounting/notices/preview — lp_relations (lp_portal), and the call's entity. One
      // partner's notice for an issued call, marked DRAFT: what preview_call_notices links to.
      case 'call_notice_preview': {
        if (!hasAccess(access, 'lp_relations', 'read', 'lp_portal')) return notFound()
        if (!a.call || !a.lp) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const out = await callNoticePreviewPdf(admin, { fundId, group }, a.call, a.lp)
        doc = out.ok ? { body: out.value.pdf, fileName: out.value.fileName, contentType: 'application/pdf' } : null
        break
      }
      // A distribution's DRAFT notice, as preview_distribution_notices links it: the notices' gate.
      case 'distribution_notice_preview': {
        if (!hasAccess(access, 'lp_relations', 'read', 'lp_portal')) return notFound()
        if (!a.distribution || !a.lp) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const out = await distributionNoticePreviewPdf(admin, { fundId, group }, a.distribution, a.lp)
        doc = out.ok ? { body: out.value.pdf, fileName: out.value.fileName, contentType: 'application/pdf' } : null
        break
      }
      // /api/accounting/close-bundle?format=zip — accounting, plus lp_capital and gp_economics (the
      // bundle holds every partner's capital and the carry), and the bundle's entity.
      case 'close_bundle': {
        if (!hasAccess(access, 'accounting', 'read') || !hasAccess(access, 'lp_capital', 'read') || !hasAccess(access, 'gp_economics', 'read')) return notFound()
        if (!a.period) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        if (!vehicleId || !canSeeVehicle(access, vehicleId)) return notFound()
        const bundle = await loadCloseBundle(admin, fundId, vehicleId, { periodId: a.period })
        if (!bundle) return notFound()
        const zip = await closeBundleZip(bundle, group)
        doc = { body: zip.body, fileName: zip.fileName, contentType: 'application/zip' }
        break
      }
      // /api/accounting/statement-review/export — lp_capital (lp_tracking), and the review's entity.
      case 'statement_review': {
        if (!hasAccess(access, 'lp_capital', 'read', 'lp_tracking')) return notFound()
        if (!a.review) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        if (!vehicleId || !canSeeVehicle(access, vehicleId)) return notFound()
        const review = await getReview(admin, fundId, { id: vehicleId, name: group }, { id: a.review })
        if (!review.ok) return notFound()
        const pdf = await reviewPdf(review.value)
        doc = { body: pdf.body, fileName: pdf.fileName, contentType: 'application/pdf' }
        break
      }
      // /api/accounting/forecast/export?format=xlsx — accounting; the forecast service re-checks it,
      // the entity and, for a management company, the Management company grant.
      case 'forecast_workbook': {
        if (!hasAccess(access, 'accounting', 'read')) return notFound()
        const interval = a.interval
        if (!a.vehicle || !a.start || !a.end || (interval !== 'month' && interval !== 'quarter' && interval !== 'year')) return notFound()
        doc = await forecastWorkbookDocument({ admin, fundId, userId: claims.userId, access }, {
          vehicle: a.vehicle, planId: a.plan ?? undefined, versionId: a.version ?? undefined,
          view: (a.view as 'actual' | 'plan' | 'combined' | null) ?? undefined, start: a.start, end: a.end, interval,
        })
        break
      }
      // /api/portfolio/valuation-support/pack — portfolio (investments); the loader scopes every
      // holding and transaction to the member's entities, and refuses an entity they cannot see.
      case 'valuation_support': {
        if (!hasAccess(access, 'portfolio', 'read', 'investments')) return notFound()
        const periodEnd = a.period_end && /^\d{4}-\d{2}-\d{2}$/.test(a.period_end) ? a.period_end : null
        if (!periodEnd) return notFound()
        const support = await loadValuationSupport(
          { admin, fundId, portfolioGroup: '', userId: claims.userId, access },
          { vehicle: a.vehicle ?? null, periodEnd },
        )
        const pack = await buildValuationPackForFund(admin, fundId, support)
        doc = { body: pack.body, fileName: pack.fileName, contentType: 'application/zip' }
        break
      }
      // /api/accounting/fee-periods/invoice — accounting, and the vehicle's entity.
      case 'fee_invoice': {
        if (!hasAccess(access, 'accounting', 'read') || !a.id) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        if (!vehicleId || !canSeeVehicle(access, vehicleId)) return notFound()
        doc = await feeInvoiceDocument(admin, fundId, group, a.id)
        break
      }
      // /api/accounting/partnership-invoices/<id>/pdf — accounting, and BOTH entities on the invoice
      // (a management company through its own grant), as that route checks them.
      case 'partnership_invoice': {
        if (!hasAccess(access, 'accounting', 'read') || !a.id) return notFound()
        const inv = await getPartnershipInvoice(admin, fundId, a.id)
        if (!inv || inv.status === 'void') return notFound()
        for (const name of [inv.from.name, inv.to.name]) await resolveVehicleWithAccess(admin, access, name, 'read')
        const out = await partnershipInvoiceDocument(admin, fundId, a.id)
        if (!out) return notFound()
        doc = { body: out.body, fileName: out.fileName, contentType: 'application/pdf' }
        break
      }
      // /api/accounting/distributions/workbook — lp_capital, and the vehicle's entity.
      case 'distribution_workbook': {
        if (!hasAccess(access, 'lp_capital', 'read')) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        if (!vehicleId || !canSeeVehicle(access, vehicleId)) return notFound()
        if (a.id) {
          doc = await distributionWorkbookDocument(admin, fundId, group, { distributionId: a.id })
        } else {
          const total = Number(a.total)
          if (!Number.isFinite(total) || total <= 0 || !a.as_of || !ISO_DATE.test(a.as_of)) return notFound()
          doc = await distributionWorkbookDocument(admin, fundId, group, { total, asOf: a.as_of, method: a.method === 'pro_rata' ? 'pro_rata' : 'waterfall' })
        }
        break
      }
      // /api/accounting/distributions/payouts — lp_capital, admin-only (full account numbers), logged.
      case 'distribution_payouts': {
        if (!hasAccess(access, 'lp_capital', 'read') || adminOnlyDenial(access.role, HANDLER_CHECKED.payoutSheet)) return notFound()
        if (!a.id) return notFound()
        const group = await resolveVehicle(admin, fundId, a.vehicle ?? undefined, { access })
        const vehicleId = await vehicleIdByName(admin, fundId, group)
        if (!vehicleId || !canSeeVehicle(access, vehicleId)) return notFound()
        const { data: who } = await admin.auth.admin.getUserById(claims.userId)
        const out = await distributionPayoutDocument(admin, fundId, group, a.id, { fundName: await fundNameFor(admin, fundId, group), generatedBy: who?.user?.email ?? null })
        if (out) {
          await recordAudit(admin, {
            fundId, vehicleId, actorId: claims.userId, action: 'distribution.payout_sheet', subjectType: 'distribution', subjectId: a.id,
            details: { partners: out.rows.length, withBankDetails: out.rows.filter(r => r.wire).length, ready: out.rows.filter(r => r.ready).length },
          })
          doc = { body: out.body, fileName: out.fileName, contentType: out.contentType }
        }
        break
      }
      // /api/views/[id]/export — level 'any'; every block is checked against this member's access as
      // it loads, so the file holds only what the view shows them now.
      case 'custom_view': {
        const format = a.format === 'xlsx' ? 'xlsx' : a.format === 'pdf' ? 'pdf' : null
        if (!a.view || !format) return notFound()
        doc = await customViewDocument({ admin, fundId, userId: claims.userId, access }, {
          view: a.view, format, arguments: Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'view' && k !== 'format')),
        })
        break
      }
      default:
        return notFound()
    }
  } catch (e) {
    if (e instanceof VehicleResolutionError || e instanceof VehicleAccessError) return notFound()
    if (e instanceof CustomViewError || e instanceof ViewSpecError) return notFound()
    // The service's refusals (no access, an entity or plan not theirs) read like any other refusal.
    if (e instanceof ForecastError && (e.status === 403 || e.status === 404)) return notFound()
    if (e instanceof ForecastError) return NextResponse.json({ error: e.message }, { status: e.status })
    if (e instanceof DocumentBuildError) return NextResponse.json({ error: e.message }, { status: 500 })
    console.error('[agent/reports]', claims.kind, e)
    return NextResponse.json({ error: 'This document could not be generated. Try again, or ask for a new link.' }, { status: 500 })
  }
  if (!doc) return notFound()
  return documentResponse(doc)
}

function documentResponse(doc: FundDocument) {
  return new NextResponse(new Uint8Array(doc.body), {
    headers: {
      'Content-Type': doc.contentType,
      // A PDF opens in the tab; a ZIP or a workbook can only be saved.
      'Content-Disposition': `${doc.contentType === 'application/pdf' ? 'inline' : 'attachment'}; filename="${doc.fileName.replace(/"/g, '')}"`,
      // A bearer URL: keep it out of shared caches and out of the Referer of anything it links to.
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

async function portalStatement(admin: ReturnType<typeof createAdminClient>, fundId: string, userId: string) {
  if (!(await lpConnectorEnabled(admin, fundId))) return notFound()
  const principal = await connectorPrincipal(admin, userId, fundId)
  if (!principal) return notFound()
  let investorIds: string[]
  try {
    investorIds = await portalStatementInvestors(admin, principal, fundId)
  } catch (e) {
    if (e instanceof PortalError) return notFound()
    throw e
  }
  let result: { pdf: Buffer; fileName: string } | null
  try {
    result = await generateLiveInvestorReportPdf(admin, { fundId, investorIds })
  } catch (e) {
    console.error('[agent/reports] portal_statement', e)
    return NextResponse.json({ error: 'This document could not be generated. Try again, or ask for a new link.' }, { status: 500 })
  }
  if (!result) return notFound()
  await logLpAccessEvent(admin, {
    fundId, lpAccountId: principal.lpAccountId, authUserId: userId, lpInvestorId: investorIds[0] ?? null,
    eventType: 'download', targetType: 'snapshot', targetTitle: result.fileName, metadata: { investor_ids: investorIds, format: 'pdf', live: true },
  })
  return documentResponse({ body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' })
}

/** A letter shared with the investor, checked as the portal's own letter PDF route checks it, at the click. */
async function portalLetterDocument(admin: ReturnType<typeof createAdminClient>, fundId: string, userId: string, letterId: string) {
  if (!(await lpConnectorEnabled(admin, fundId))) return notFound()
  const principal = await connectorPrincipal(admin, userId, fundId)
  if (!principal) return notFound()
  let share: { fundId: string; sharedInvestorIds: string[] }
  try {
    share = await portalLetterShare(admin, principal, letterId)
  } catch (e) {
    if (e instanceof PortalError) return notFound()
    throw e
  }
  // The connection is bound to one fund; a letter from another fund the LP holds is not this link's.
  if (share.fundId !== fundId) return notFound()
  let result: { pdf: Buffer; fileName: string } | null
  try {
    result = await generateLetterPdf(admin, { fundId, letterId })
  } catch (e) {
    console.error('[agent/reports] portal_letter', e)
    return NextResponse.json({ error: 'This document could not be generated. Try again, or ask for a new link.' }, { status: 500 })
  }
  if (!result) return notFound()
  await logLpAccessEvent(admin, {
    fundId, lpAccountId: principal.lpAccountId, authUserId: userId, lpInvestorId: share.sharedInvestorIds[0] ?? null,
    eventType: 'download', targetType: 'letter', targetId: letterId, targetTitle: result.fileName,
    metadata: { investor_ids: share.sharedInvestorIds, format: 'pdf' },
  })
  return documentResponse({ body: result.pdf, fileName: result.fileName, contentType: 'application/pdf' })
}

// Two messages, not one. They used to be the same — "expired or not available" — and a link reused
// after its hour (an assistant re-sharing one from earlier in the conversation) read exactly like a
// broken route.
function expired() {
  return NextResponse.json(
    { error: 'This link has expired — links last an hour. Ask the assistant for the document again to get a new one.' },
    { status: 410 },
  )
}

function notFound() {
  return NextResponse.json({ error: 'This link is not available to you.' }, { status: 404 })
}
