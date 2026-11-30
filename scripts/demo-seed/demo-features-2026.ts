/**
 * Fill the demo fund's newer pages: the management fee schedule, recurring entries, a declared and
 * paid distribution, an administrator's figures and two statement reviews. Run after the other demo
 * seeds (demo-seed-2026 through demo-bank-rec-book).
 *
 *   npx tsx --env-file=.env.local scripts/demo-seed/demo-features-2026.ts
 *
 * Every step goes through the app's own functions (the ones the pages and MCP tools call), so the
 * rows are what the app itself would write. Every figure is invented, like the rest of the demo fund.
 *
 *   1. Fee schedule, both funds: 2% of commitments quarterly in arrears from 2022, stepping down to
 *      1.5% of invested capital in 2027. Periods are generated, and each past period is linked to
 *      the fee entry already on the books for its quarter, so it reads as posted. Fund I's Q3 2026
 *      period has no entry, so it shows as due.
 *   2. Recurring entries: Fund I accrues the audit fee monthly, Fund II accrues the administrator's
 *      fee quarterly. Both remind; neither books anything by itself.
 *   3. Fund I distribution: 500,000 declared on 2026-11-13 through the preview's split, signed off,
 *      then paid on 2026-11-20 from cash.
 *   4. Fund I review settings: materiality, the reviewer's instructions and two watched accounts.
 *   5. Statement reviews: Fund I on an administrator's Q3 2026 package (the books' own statements
 *      with one partner's ending capital 1,250 higher, so there is one finding to show), and Fund II
 *      from its own books for Q2 2026. No admin pull is saved: a pull writes LP positions, which
 *      would sit beside the books on a vehicle that keeps its own.
 *
 * Idempotent where the app is: the schedule and settings are upserts, periods regenerate, recurring
 * entries and the distribution are skipped when one with the same name or date exists, and a review
 * is skipped when one already exists for its period end. Undo with demo-features-2026-remove.sql.
 */
import { createAdminClient } from '@/lib/supabase/admin'
import { ACTUAL_BOOK } from '@/lib/accounting/books'
import { saveFeeSchedule } from '@/lib/accounting/fee-schedule'
import { generateFeePeriods, listFeePeriods } from '@/lib/accounting/fee-periods'
import { runRecurringAction } from '@/lib/accounting/recurring-entries'
import { previewDistribution, declareDistribution, signOffDistribution } from '@/lib/accounting/distributions'
import { buildAllocationEntry } from '@/lib/accounting/allocation-actions'
import { persistEntry } from '@/lib/accounting/persist'
import { runReview, listReviews } from '@/lib/statement-review/store'
import { saveSettings } from '@/lib/statement-review/settings'
import { packageFromBooks } from '@/lib/statement-review/from-books'

const FUND = 'e2dfd2bf-ced3-4647-8277-096e616a6eab'
const VEHICLES = {
  'Fund I': '061ee98b-cea1-465e-a73c-d597df4afaba',
  'Fund II': 'd73f3df5-5a2f-4c34-b431-e6c8d71fd4e9',
} as const
type Group = keyof typeof VEHICLES
const AGENT_EMAIL = process.env.DEMO_AGENT_EMAIL ?? 'demo-agent@hemrock.invalid'

const FEE_SCHEDULE = {
  frequency: 'quarterly',
  start: '2022-01-01',
  end: '2032-01-01',
  timing: 'arrears',
  steps: [
    { from: '2022-01-01', rate: 0.02, basis: 'commitments' },
    { from: '2027-01-01', rate: 0.015, basis: 'invested' },
  ],
  postMode: 'off',
  reminderDays: 7,
}

const RECURRING: Record<Group, { name: string; memo: string; frequency: string; amount: number; startDate: string }> = {
  'Fund I': { name: 'Accrue the annual audit fee', memo: 'Audit fee accrual, {month}', frequency: 'monthly', amount: 2_500, startDate: '2026-10-31' },
  'Fund II': { name: "Accrue the administrator's fee", memo: 'Fund administration, {quarter}', frequency: 'quarterly', amount: 7_500, startDate: '2026-09-30' },
}

const DISTRIBUTION = { group: 'Fund I' as Group, total: 500_000, declared: '2026-11-13', paid: '2026-11-20', description: 'Proceeds from a secondary sale (sample)' }
const PULL = { group: 'Fund I' as Group, asOf: '2026-09-30', start: '2026-07-01', navBump: 1_250 }
const SELF_REVIEW = { group: 'Fund II' as Group, start: '2026-04-01', end: '2026-06-30' }

function ok<T>(label: string, r: T): Exclude<T, { error: string }> {
  if (r && typeof r === 'object' && 'error' in (r as any)) throw new Error(`${label}: ${(r as any).error}`)
  if (r && typeof r === 'object' && (r as any).ok === false) throw new Error(`${label}: ${(r as any).message ?? JSON.stringify(r)}`)
  return r as any
}

async function main() {
  const admin = createAdminClient() as any
  const { data: users } = await admin.auth.admin.listUsers({ perPage: 1000 })
  const userId: string | undefined = users.users.find((u: { email?: string }) => u.email === AGENT_EMAIL)?.id
  if (!userId) throw new Error(`No ${AGENT_EMAIL}; run scripts/demo-agent-account.ts first.`)

  // 1. Fee schedule and periods.
  for (const group of Object.keys(VEHICLES) as Group[]) {
    ok(`${group} fee schedule`, await saveFeeSchedule(admin, FUND, group, FEE_SCHEDULE, { userId }))
    const gen = ok(`${group} fee periods`, await generateFeePeriods(admin, FUND, group))
    console.log(`${group}: fee periods +${gen.added} ~${gen.updated} kept ${gen.kept}`)

    // Link each past period to the fee entry already booked on its last day.
    const view = ok(`${group} fee period list`, await listFeePeriods(admin, FUND, group))
    const { data: feeLines } = await admin.from('journal_postings')
      .select('amount, journal_entry_id, journal_entries!inner(id, entry_date, status), chart_of_accounts!inner(code)')
      .eq('fund_id', FUND).eq('vehicle_id', VEHICLES[group]).eq('chart_of_accounts.code', '5000')
      .eq('book', ACTUAL_BOOK).eq('journal_entries.status', 'posted')
    const byDate = new Map<string, { entryId: string; amount: number }>()
    for (const l of feeLines ?? []) {
      const date = l.journal_entries.entry_date as string
      const cur = byDate.get(date) ?? { entryId: l.journal_entry_id, amount: 0 }
      cur.amount += Number(l.amount)
      byDate.set(date, cur)
    }
    let linked = 0
    for (const p of view.periods) {
      const booked = byDate.get(p.end)
      if (!booked || p.postings.length > 0) continue
      const { error } = await admin.from('management_fee_periods').update({
        postings: [{ kind: 'charge', date: p.end, entryId: booked.entryId, amount: Math.round(booked.amount * 100) / 100 }],
        status: 'posted', updated_at: new Date().toISOString(),
      }).eq('id', p.id).eq('fund_id', FUND)
      if (error) throw error
      linked++
    }
    console.log(`${group}: ${linked} past periods linked to their fee entries`)
  }

  // 2. Recurring entries.
  const who = { fundId: FUND, userId, role: 'admin', mayTouchInvestments: async () => true }
  for (const group of Object.keys(VEHICLES) as Group[]) {
    const r = RECURRING[group]
    const { data: existing } = await admin.from('accounting_schedules').select('id').eq('fund_id', FUND).eq('vehicle_id', VEHICLES[group]).eq('name', r.name).maybeSingle()
    if (existing) { console.log(`${group}: recurring entry already there`); continue }
    const { data: accts } = await admin.from('chart_of_accounts').select('id, code').eq('fund_id', FUND).eq('vehicle_id', VEHICLES[group]).in('code', ['5100', '2000'])
    const id = (code: string) => (accts ?? []).find((a: any) => a.code === code)?.id
    const res = await runRecurringAction(admin, who, group, {
      action: 'create', template: 'accrue_expense',
      entry: {
        name: r.name, memo: r.memo, sourceType: 'partnership_expense', frequency: r.frequency, dayOfMonth: 'last',
        startDate: r.startDate, mode: 'remind', reminderDays: 5, requiredForClose: true,
        lines: [{ accountId: id('5100'), amount: r.amount }, { accountId: id('2000'), amount: -r.amount }],
      },
    })
    if (res.status >= 400) throw new Error(`${group} recurring entry: ${JSON.stringify(res.body)}`)
    console.log(`${group}: recurring entry "${r.name}"`)
  }

  // 3. Distribution, declared, signed off and paid.
  {
    const { group, total, declared, paid, description } = DISTRIBUTION
    const { data: existing } = await admin.from('distributions').select('id').eq('fund_id', FUND).eq('vehicle_id', VEHICLES[group]).eq('distribution_date', declared).maybeSingle()
    if (existing) console.log(`${group}: distribution on ${declared} already there`)
    else {
      const preview = await previewDistribution(admin, FUND, group, total, declared)
      const d = ok(`${group} declare`, await declareDistribution(admin, FUND, group, userId, {
        requestKey: `demo-distribution-${declared}`,
        distributionDate: declared,
        description,
        lines: preview.lines.map(l => ({ lpEntityId: l.lpEntityId, amount: l.amount })),
        carryLines: preview.carryLines.map(l => ({ lpEntityId: l.lpEntityId, amount: l.amount })),
        splitMethod: preview.method,
        tiers: preview.tiers ?? null,
        lineBreakdown: preview.method === 'waterfall' ? preview.lineBreakdown : null,
        character: preview.suggestedCharacter,
      }))
      ok(`${group} sign-off`, await signOffDistribution(admin, FUND, group, userId, d.distributionId, { note: 'Split checked against the waterfall terms.' }))
      const perLp = Object.fromEntries([...preview.lines, ...preview.carryLines].map(l => [l.lpEntityId, l.amount]))
      const built = ok(`${group} payment`, await buildAllocationEntry(admin, FUND, group, { action: 'distribution', entryDate: paid, memo: `Distribution paid: ${description}`, perLp }))
      ok(`${group} payment post`, await persistEntry(admin, FUND, group, userId, built.entry, 'posted'))
      console.log(`${group}: distribution of ${total} declared ${declared}, paid ${paid}`)
    }
  }

  // 4. Review settings.
  const fund1 = { id: VEHICLES[PULL.group], name: PULL.group }
  ok('Fund I review settings', await saveSettings(admin, { fundId: FUND, userId }, fund1.id, {
    materiality: { amount: 1_000, nav_share: 0.0005 },
    instructions: 'Tie every partner to the administrator to the dollar. Ask about any management fee that differs from the fee schedule before accepting it.',
    watch_accounts: [
      { account: '5100', note: 'Partnership expenses: compare with the budget each quarter.', threshold: 25_000 },
      { account: '2000', note: 'Accrued expenses should clear within two quarters.' },
    ],
  }))
  // 5. Statement reviews.
  const reviewed = async (vehicleId: string, end: string) => ((await listReviews(admin, FUND, vehicleId)) as any[]).some(r => r.periodEnd === end)
  if (await reviewed(fund1.id, PULL.asOf)) console.log(`${PULL.group}: review for ${PULL.asOf} already there`)
  else {
    // The administrator's package: the books' own statements for the quarter, with one partner's
    // ending capital 1,250 higher, and its fund totals left as the books state them.
    const { pkg } = await packageFromBooks(admin, FUND, fund1, { start: PULL.start, end: PULL.asOf })
    const doc = 'Fund I Q3 2026 statements (sample).pdf'
    let bumped = false
    const partners = (pkg.partners ?? []).map(p => {
      if (bumped || !p.lpEntityId || p.ending == null) return p
      bumped = true
      return { ...p, ending: Math.round((p.ending + PULL.navBump) * 100) / 100, cite: { ...(p.cite ?? {}), ending: { document: doc, page: 4, label: 'Ending capital' } } }
    })
    const given = { ...pkg, source: 'administrator', documents: [{ name: doc, kind: 'statements', pages: 12 }], partners }
    ok(`${PULL.group} review`, await runReview(admin, { fundId: FUND, userId }, fund1, { input: 'package', package: given, periodStart: PULL.start, periodEnd: PULL.asOf }))
    console.log(`${PULL.group}: statement review run on the administrator's package`)
  }
  const fund2 = { id: VEHICLES[SELF_REVIEW.group], name: SELF_REVIEW.group }
  if (await reviewed(fund2.id, SELF_REVIEW.end)) console.log(`${SELF_REVIEW.group}: review for ${SELF_REVIEW.end} already there`)
  else {
    ok(`${SELF_REVIEW.group} review`, await runReview(admin, { fundId: FUND, userId }, fund2, { input: 'books', periodStart: SELF_REVIEW.start, periodEnd: SELF_REVIEW.end }))
    console.log(`${SELF_REVIEW.group}: statement review run from the books`)
  }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1) })
