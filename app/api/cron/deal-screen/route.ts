import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { dbError } from '@/lib/api-error'
import { cronAuthDenial } from '@/lib/security/cron-auth'
import { kickCron } from '@/lib/cron/kick'
import { recordScreenFailure, runDealScreen } from '@/lib/deals/screening/run'
import type { ScreenDoor } from '@/lib/deals/screening/skill'

/**
 * Drains the deal-screen queue: inbound deals waiting on the fund's screening skill (queued by
 * lib/deals/screening/service.ts, on arrival or when someone asks for a screen).
 *
 * Out of band from the inbound webhook on purpose: a skill run can take a minute or more (longer
 * with code execution). Started when a deal is queued, and by the daily tick as a safety net. A
 * full batch starts the next run. A failed screen is retried twice, then marked failed with the
 * reason, which the deal page shows.
 *
 * Auth: `Authorization: Bearer ${CRON_SECRET}`, as for the other crons.
 */

export const maxDuration = 300

const BATCH_SIZE = 4
const TIME_BUDGET_MS = 200_000

export async function GET(req: NextRequest) {
  const denied = cronAuthDenial(req)
  if (denied) return denied

  const started = Date.now()
  const admin = createAdminClient()
  const db = admin as any

  // Self-heal: a screen left 'running' by an invocation that was killed goes back on the queue.
  const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString()
  await db.from('inbound_deals').update({ screen_status: 'pending' })
    .eq('screen_status', 'running').lt('screen_started_at', staleCutoff)

  const { data, error } = await db.from('inbound_deals')
    .select('id, fund_id, screen_attempts, screen_door, screen_requested_by')
    .eq('screen_status', 'pending')
    .order('created_at', { ascending: true })
    .limit(BATCH_SIZE)
  if (error) return dbError(error, 'cron-deal-screen')

  const deals = (data as any[]) ?? []
  if (deals.length === 0) return NextResponse.json({ ok: true, screened: 0 })

  let screened = 0
  let failed = 0
  for (const deal of deals) {
    if (Date.now() - started > TIME_BUDGET_MS) break
    const { data: claimed } = await db.from('inbound_deals')
      .update({ screen_status: 'running', screen_started_at: new Date().toISOString() })
      .eq('id', deal.id).eq('screen_status', 'pending')
      .select('id').maybeSingle()
    if (!claimed) continue

    const door = (['automatic', 'app', 'mcp'].includes(deal.screen_door) ? deal.screen_door : 'automatic') as ScreenDoor
    let message: string | null = null
    try {
      const out = await runDealScreen(admin, deal.fund_id, deal.id, { door, runBy: deal.screen_requested_by ?? null })
      if (out.ok) screened++
      else message = out.error
    } catch (err) {
      message = err instanceof Error ? err.message : 'The screen failed.'
    }
    if (message) {
      failed++
      await recordScreenFailure(admin, deal.fund_id, deal.id, deal.screen_attempts ?? 0, message)
    }
  }

  if (deals.length === BATCH_SIZE && screened + failed > 0) await kickCron('deal-screen')
  return NextResponse.json({ ok: true, screened, failed })
}
