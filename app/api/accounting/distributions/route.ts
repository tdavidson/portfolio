import { vehicleIdByName } from '@/lib/accounting/vehicle-id'
import { recordAudit } from '@/lib/audit/events'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
// lp_capital domain (lib/access/route-domains.ts) — this is per-partner capital data, gated
// exactly like capital calls, its inbound mirror.
import { assertWriteAccess, assertReadAccess } from '@/lib/api-helpers'
import { resolveGroupOr400 } from '@/lib/accounting/http-vehicle'
import { declareDistribution, listDistributions, signOffDistribution } from '@/lib/accounting/distributions'
import { previewWithChecks } from '@/lib/accounting/distribution-review'
import { runDistributionAdminCheck } from '@/lib/accounting/distribution-admin-check-run'
import { recordRegisterPayments } from '@/lib/accounting/register-import'
import { postDistributionDeductions } from '@/lib/accounting/call-extras'
import { voidDistribution } from '@/lib/accounting/distribution-void'
import { loadMayTouchInvestments } from '@/lib/accounting/investment-access'

// GET — declared distributions for the vehicle, newest first.
export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const group = await resolveGroupOr400(admin, gate, req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group
  return NextResponse.json(await listDistributions(admin, gate.fundId, group))
}

// POST — { action: 'preview' | 'declare' | 'sign_off' | 'void', … }
//   void: { distributionId, reason, reverseDate? } → void the declaration entries (or reverse them on
//         reverseDate when the declaration is in a closed period) and mark the register row void
//   sign_off: { distributionId, note?, clear? } → record (or withdraw) the caller's review of the calc
//   admin_check: { csv | rows, file_name?, distributionId | total?, asOf?, method? }
//            → the administrator's distribution file against the books, partner by partner; kept on
//              a declared distribution, returned only for a preview
//   preview: { total, asOf?, method?: 'waterfall' | 'pro_rata' }
//            → the split, writing nothing. Through the waterfall when the vehicle has carry
//              terms (LP lines + carry lines + the tier breakdown), else pro-rata by capital.
//   declare: { distributionDate, description?, lines, carryLines?, splitMethod?, tiers?, lineBreakdown?, kind?, character? }
//            → Dr each partner's capital, Cr 2300 Distributions payable; carry as its own entry
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = await assertWriteAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate

  const body = await req.json().catch(() => ({}))
  const group = await resolveGroupOr400(admin, gate, body?.group ?? req.nextUrl.searchParams.get('group'))
  if (group instanceof NextResponse) return group


  if (body?.action === 'preview') {
    const total = Number(body?.total)
    if (!Number.isFinite(total) || total <= 0) return NextResponse.json({ error: 'A positive total is required' }, { status: 400 })
    const asOf = typeof body?.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.asOf)
      ? body.asOf
      : new Date().toISOString().slice(0, 10)
    const method = body?.method === 'pro_rata' ? 'pro_rata' : 'waterfall'
    // With the pre-declare checks (lib/accounting/distribution-check.ts): ties, terms, cash, warnings.
    return NextResponse.json(await previewWithChecks(admin, gate.fundId, group, total, asOf, method))
  }

  if (body?.action === 'declare') {
    // Character is optional: omitting it leaves the distribution uncharacterised, which is a
    // legitimate state and the one every pre-existing row is in. Supplying a partial split is
    // not — declareDistribution refuses anything that doesn't sum to the declared total.
    const c = body?.character
    const t = body?.tiers
    const result = await declareDistribution(admin, gate.fundId, group, user.id, {
      requestKey: typeof body.requestKey === 'string' ? body.requestKey.slice(0, 100) : undefined,
      distributionDate: String(body?.distributionDate ?? ''),
      description: body?.description ?? null,
      lines: Array.isArray(body?.lines) ? body.lines : [],
      carryLines: Array.isArray(body?.carryLines) ? body.carryLines : [],
      splitMethod: body?.splitMethod,
      tiers: t && typeof t === 'object'
        ? {
            returnOfCapital: Number(t.returnOfCapital ?? 0),
            preferred: Number(t.preferred ?? 0),
            catchUp: Number(t.catchUp ?? 0),
            carry: Number(t.carry ?? 0),
            profitToLP: Number(t.profitToLP ?? 0),
            toLP: Number(t.toLP ?? 0),
            toGP: Number(t.toGP ?? 0),
            // The GP's own capital, outside the tiers: stored so its notice can state it.
            ...(Number(t.carryFree) > 0 ? { carryFree: Number(t.carryFree), carryFreeCapital: Number(t.carryFreeCapital ?? 0) } : {}),
          }
        : null,
      lineBreakdown: Array.isArray(body?.lineBreakdown)
        ? body.lineBreakdown.map((b: any) => ({
            lpEntityId: String(b?.lpEntityId ?? ''),
            returnOfCapital: Number(b?.returnOfCapital),
            preferred: Number(b?.preferred),
            profit: Number(b?.profit),
          }))
        : null,
      kind: body?.kind,
      character: c
        ? {
            returnOfCapital: Number(c.returnOfCapital ?? 0),
            realizedGain: Number(c.realizedGain ?? 0),
            income: Number(c.income ?? 0),
          }
        : undefined,
    })
    if ('error' in result) return NextResponse.json({ error: result.error }, { status: 400 })
    const date = String(body.distributionDate)
    const lines = linesOf(body.lines)
    const extras: Record<string, unknown> = {}
    // 1. Fees, tax withheld or an unpaid call netted off — taken from what the partner is owed.
    if (Array.isArray(body?.deductions) && body.deductions.length > 0) {
      const d = await postDistributionDeductions(admin, gate.fundId, group, user.id, { distributionId: result.distributionId, date, lines, deductions: body.deductions })
      Object.assign(extras, 'error' in d ? { deductionsError: d.error } : { deductionsPosted: d.posted })
    }
    // 2. Imported from a spreadsheet: what has already been paid out to each partner.
    if (Array.isArray(body?.payments) && body.payments.length > 0) {
      const paid = await recordRegisterPayments(admin, gate.fundId, group, user.id, {
        kind: 'distribution', registerId: result.distributionId, registerDate: date, lines, payments: body.payments,
      })
      Object.assign(extras, 'error' in paid ? { paymentsError: paid.error } : { paymentsPosted: paid.posted })
    }
    await recordAudit(admin, {
      fundId: gate.fundId, vehicleId: await vehicleIdByName(admin, gate.fundId, group), actorId: user.id,
      action: 'distribution.declare', subjectType: 'distribution', subjectId: result.distributionId,
      details: { date, total: Array.from(lines.values()).reduce((s, v) => s + v, 0), partners: lines.size, ...extras },
    })
    return NextResponse.json({ ...result, ...extras })
  }

  if (body?.action === 'sign_off') {
    const distributionId = String(body?.distributionId ?? '')
    if (!distributionId) return NextResponse.json({ error: 'distributionId is required' }, { status: 400 })
    const clear = body?.clear === true
    const out = await signOffDistribution(admin, gate.fundId, group, user.id, distributionId, { note: body?.note ?? null, clear })
    if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status })
    await recordAudit(admin, {
      fundId: gate.fundId, vehicleId: await vehicleIdByName(admin, gate.fundId, group), actorId: user.id,
      action: clear ? 'distribution.sign_off_cleared' : 'distribution.sign_off', subjectType: 'distribution', subjectId: distributionId,
      details: { note: out.signOff?.note ?? null },
    })
    return NextResponse.json(out)
  }

  if (body?.action === 'admin_check') {
    const out = await runDistributionAdminCheck(admin, gate.fundId, group, user.id, {
      csv: body?.csv, rows: body?.rows, fileName: body?.file_name,
      distributionId: body?.distributionId, total: body?.total, asOf: body?.asOf, method: body?.method,
    })
    if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status })
    if (out.saved) {
      await recordAudit(admin, {
        fundId: gate.fundId, vehicleId: await vehicleIdByName(admin, gate.fundId, group), actorId: user.id,
        action: 'distribution.admin_check', subjectType: 'distribution', subjectId: String(body?.distributionId),
        details: { counts: out.check.counts, adminTotal: out.check.adminTotal, expectedTotal: out.check.expectedTotal },
      })
    }
    return NextResponse.json(out)
  }

  if (body?.action === 'void') {
    // Admin-only in effect: the declaration entries are posted, and voiding or reversing a posted
    // entry is (changeEntryState checks the role).
    const out = await voidDistribution(admin, {
      fundId: gate.fundId, role: gate.role, userId: user.id,
      mayTouchInvestments: () => loadMayTouchInvestments(admin, gate, user.id),
    }, group, {
      distributionId: String(body?.distributionId ?? ''),
      reason: String(body?.reason ?? ''),
      reverseDate: typeof body?.reverseDate === 'string' && body.reverseDate ? body.reverseDate : null,
    })
    if ('error' in out) return NextResponse.json({ error: out.error }, { status: out.status })
    return NextResponse.json(out)
  }

  return NextResponse.json({ error: "action must be 'preview', 'declare', 'sign_off', 'admin_check' or 'void'" }, { status: 400 })
}

/** The register's own lines, per partner, for capping imported payments. */
function linesOf(raw: unknown): Map<string, number> {
  const out = new Map<string, number>()
  for (const l of Array.isArray(raw) ? raw : []) if (l && typeof l.lpEntityId === 'string') out.set(l.lpEntityId, (out.get(l.lpEntityId) ?? 0) + (Number(l.amount) || 0))
  return out
}
