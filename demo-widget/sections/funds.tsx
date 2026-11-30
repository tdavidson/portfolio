import { Suspense, useEffect, type ReactNode } from 'react'
import Link from 'next/link'
import { FundDetailView } from '@/app/(app)/funds/[id]/fund-detail-view'
import { MancoDetailView } from '@/app/(app)/funds/[id]/manco-detail-view'
import { BankView } from '@/app/(app)/funds/bank/view'
import { CapitalAccountsView } from '@/app/(app)/funds/capital-accounts/view'
import { LpStatementView } from '@/app/(app)/funds/capital-accounts/[lpEntityId]/view'
import { ForecastView } from '@/app/(app)/funds/forecast/view'
import { JournalPageView } from '@/app/(app)/funds/journal/page-view'
import { LedgerView } from '@/app/(app)/funds/ledger/view'
import { MigrateView } from '@/app/(app)/funds/migrate/view'
import { OpeningBalancesView } from '@/app/(app)/funds/opening-balances/view'
import { SnapshotCutover } from '@/app/(app)/funds/opening-balances/snapshot-cutover'
import { PartnershipExpensesView } from '@/app/(app)/funds/partnership-expenses/view'
import { FundPerformanceView } from '@/app/(app)/funds/performance/view'
import { PeriodsView } from '@/app/(app)/funds/periods/view'
import { ReceiptsView } from '@/app/(app)/funds/receipts/view'
import { ScheduleOfInvestmentsView } from '@/app/(app)/funds/schedule-of-investments/view'
import { StatementsView } from '@/app/(app)/funds/statements/view'
import { StatusView } from '@/app/(app)/funds/status/view'
import { TaxView } from '@/app/(app)/funds/tax/view'
import { ReviewView } from '@/app/(app)/funds/review/view'
import { useAppNavigate } from '@/components/app-runtime'
import { AccountingPageHeader, AccountingBody } from '@/components/accounting-chrome'
import { FundSubpageChrome, FundScopeSync } from '@/components/fund-subpage-chrome'
import { FundSwitcher } from '@/components/accounting-vehicle'
import { FirmVehiclesTable } from '@/components/accounting/firm-vehicles'
import { EntityIndex } from '@/components/accounting/entity-index'
import type { IndexEntity } from '@/lib/accounting/entity-pages'
import { FUND_SUBPAGE_SLUGS } from '@/components/fund-subpages'
import { sectionForSlug } from '@/lib/accounting/nav'
import { capitalActionFromParam } from '@/lib/accounting/capital-action'
import { isManagementCompany } from '@/lib/vehicle-kinds'
import { NoData, resolveVehicle, type RouteRender, type Vehicle } from '../route-helpers'
import type { DemoSnapshot } from '../types'

/**
 * The Entities section: the app's chrome around the app's views, with the vehicle resolved from
 * the snapshot exactly as app/(app)/funds/guard.ts resolves it from the database.
 */
const SUBPAGES: Record<string, { title: string; description: string; view: ReactNode }> = {
  'bank': { title: 'Bank transactions', description: 'Import bank transactions and post to the journal', view: <BankView /> },
  'capital-accounts': { title: 'Capital accounts', description: 'Limited partner roll-forward per period', view: <Suspense fallback={null}><CapitalAccountsView /></Suspense> },
  'journal': { title: 'Journal', description: 'Every entry, to view, unpost or edit — or author entries as plain text and post them in one go.', view: <JournalPageView /> },
  'ledger': { title: 'General ledger', description: 'One account at a time: the balance carried in, every posting, and the running balance.', view: <Suspense fallback={null}><LedgerView /></Suspense> },
  'receipts': { title: 'Receipts', description: 'Receipts behind the entries, emailed in or uploaded.', view: <ReceiptsView /> },
  'partnership-expenses': { title: 'Partnership expenses', description: 'The quarterly invoices that bill the funds for the expenses this entity paid for them.', view: <PartnershipExpensesView /> },
  'performance': { title: 'Fund performance', description: 'LP-only contributions, distributions and returns through a date, from the books', view: <FundPerformanceView /> },
  'migrate': { title: 'Migrate from QuickBooks', description: 'Import the general ledger, map the accounts, and tie every period out to QuickBooks', view: null },
  'opening-balances': { title: 'Opening balances', description: 'Take over at a cutover date: enter each LP’s capital balance from their latest statement. Books one opening entry — no history to reconstruct.', view: <><div className="mb-8"><SnapshotCutover /></div><OpeningBalancesView /></> },
  'periods': { title: 'Period close', description: 'Allocate income and expenses to each partner and close the period', view: <PeriodsView /> },
  'schedule-of-investments': { title: 'Schedule of investments', description: 'Each investment at cost and fair value', view: <ScheduleOfInvestmentsView /> },
  'statements': { title: 'Financial statements', description: 'Consolidated operations, cash flows, and changes in partners capital', view: <StatementsView /> },
  'review': { title: 'Statement review', description: "Check the quarter's statements before you rely on them: what ties out, and what to ask the administrator.", view: <ReviewView /> },
  'status': { title: 'Admin', description: 'Current status and open issues', view: <StatusView /> },
  'tax': { title: 'Tax', description: "The year's book-to-tax adjustments, adjusting entries, K-1 package, partner tax forms, and the tax package for the preparer.", view: <TaxView /> },
}

/** The entity index, from the snapshot's vehicles as app/(app)/funds/entity-list.tsx loads it from the registry. */
const indexEntities = (snapshot: DemoSnapshot): IndexEntity[] => snapshot.vehicles.map(v => ({ ...v, active: true }))

function Overview({ snapshot }: { snapshot: DemoSnapshot }) {
  return (
    <div className="pt-4 md:pt-8 pb-8 w-full">
      <AccountingPageHeader title="Financials">
        Every entity the firm keeps books for. Pick one to open its pages.
      </AccountingPageHeader>
      <AccountingBody>
        <EntityIndex entities={indexEntities(snapshot)} />
      </AccountingBody>
    </div>
  )
}

function FundsSection({ slug, query, snapshot }: { slug: string; query: URLSearchParams; snapshot: DemoSnapshot }) {
  const section = sectionForSlug(slug)
  if (!section) return <NoData href={`/funds/${slug}`} />
  const action = slug === 'capital-accounts' ? capitalActionFromParam(query.get('action')) : null
  return (
    <div className="pt-4 md:pt-8 pb-8 w-full">
      <AccountingPageHeader title={section.label}>{section.desc}</AccountingPageHeader>
      <AccountingBody>
        {slug === 'status'
          ? <FirmVehiclesTable section={slug} showAdd />
          : <EntityIndex entities={indexEntities(snapshot)} section={slug} action={action} />}
      </AccountingBody>
    </div>
  )
}

function EntityLead({ v }: { v: Vehicle }) {
  return (
    <div className="pt-4 md:pt-8 pb-8 w-full">
      <Link href="/funds" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-4">All entities</Link>
      {isManagementCompany(v.kind) && v.vehicleId
        ? <MancoDetailView vehicle={v.vehicle} vehicleId={v.vehicleId} active={v.active} />
        : <FundDetailView vehicle={v.vehicle} vehicleId={v.vehicleId} />}
    </div>
  )
}

/** app/(app)/funds/[id]/capital-accounts/[lpEntityId]: one LP's capital statement. */
function LpStatement({ v, entityId, lpEntityId, query }: { v: Vehicle; entityId: string; lpEntityId: string; query: URLSearchParams }) {
  const fromLps = query.get('from') === 'lps'
  return (
    <div className="pt-4 md:pt-8 pb-8 w-full">
      <FundScopeSync vehicle={v.vehicle} vehicleId={v.vehicleId} />
      <Link href={fromLps ? '/lps/capital' : `/funds/${entityId}/capital-accounts`} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground mb-4">
        {fromLps ? 'LP capital accounts' : 'Capital accounts'}
      </Link>
      <AccountingPageHeader title="LP capital statement" actions={<FundSwitcher />} />
      <AccountingBody>
        <LpStatementView lpEntityId={lpEntityId} />
      </AccountingBody>
    </div>
  )
}

function EntitySubpage({ v, slug }: { v: Vehicle; slug: string }) {
  // Construction is the Forecast page's Investments tab now; the page renders the view bare, as the
  // app does (app/(app)/funds/[id]/forecast/page.tsx).
  if (slug === 'construction') return <ForecastView vehicle={v.vehicle} vehicleId={v.vehicleId} kind={v.kind} initialTab="investments" />
  // The app redirects /text to the journal's plain-text tab (app/(app)/funds/[id]/text/page.tsx).
  if (slug === 'text') return <Redirect href={`/funds/${v.vehicleId ?? v.vehicle}/journal?tab=text`} />
  if (slug === 'forecast') return <ForecastView vehicle={v.vehicle} vehicleId={v.vehicleId} kind={v.kind} />
  const page = SUBPAGES[slug]
  if (!page) return <NoData href={`/funds/${v.vehicleId ?? v.vehicle}/${slug}`} />
  return (
    <div className="pt-4 md:pt-8 pb-8 w-full">
      <FundSubpageChrome title={page.title} description={page.description} vehicle={v.vehicle} vehicleId={v.vehicleId}>
        {slug === 'migrate' ? <MigrateView key={v.vehicleId ?? v.vehicle} group={v.vehicle} /> : page.view}
      </FundSubpageChrome>
    </div>
  )
}

/** A server page's redirect(), as the widget does it: replace the history entry once mounted. */
function Redirect({ href }: { href: string }) {
  const navigate = useAppNavigate()
  useEffect(() => { navigate(href, { replace: true }) }, [navigate, href])
  return null
}

export const renders: Record<string, RouteRender> = {
  '/funds': ctx => <Overview snapshot={ctx.snapshot} />,
  // /funds/<section> is the firm-wide landing for that section; /funds/<entity id> the entity.
  '/funds/:x': ctx => FUND_SUBPAGE_SLUGS.has(ctx.params.x)
    ? <FundsSection slug={ctx.params.x} query={ctx.query} snapshot={ctx.snapshot} />
    : <EntityLead v={resolveVehicle(ctx.snapshot, ctx.params.x)} />,
  '/funds/:id/:slug': ctx => <EntitySubpage v={resolveVehicle(ctx.snapshot, ctx.params.id)} slug={ctx.params.slug} />,
  '/funds/:id/capital-accounts/:lpEntityId': ctx => (
    <LpStatement v={resolveVehicle(ctx.snapshot, ctx.params.id)} entityId={ctx.params.id} lpEntityId={ctx.params.lpEntityId} query={ctx.query} />
  ),
}
