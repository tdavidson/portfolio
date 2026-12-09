// The member's tool context for the Valuation support routes: the same loader serves the page, the
// pack and the valuation_support tool, so each answers with exactly the member's own entities.

import type { NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadAccessContext } from '@/lib/access/effective'
import type { AgentToolContext } from '@/lib/accounting/agent-tools'
import { lastQuarterEnd } from './mark-status'

export async function valuationSupportContext(): Promise<AgentToolContext | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const admin = createAdminClient()
  const { data: membership } = await admin.from('fund_members').select('fund_id, role').eq('user_id', user.id).maybeSingle()
  if (!membership) return null
  const m = membership as { fund_id: string; role: string }
  const access = await loadAccessContext(admin, m.fund_id, user.id, m.role)
  return { admin, fundId: m.fund_id, portfolioGroup: '', userId: user.id, access }
}

export function valuationSupportParams(req: NextRequest): { vehicle: string | null; periodEnd: string } {
  const sp = req.nextUrl.searchParams
  const raw = sp.get('period_end')
  const periodEnd = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : lastQuarterEnd(new Date().toISOString().slice(0, 10))
  const vehicle = sp.get('vehicle')?.trim() || null
  return { vehicle, periodEnd }
}
