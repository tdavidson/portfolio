import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { assertWriteAccess } from '@/lib/api-helpers'

/**
 * The Asks routes that send email or change how it is sent: the asks feature gate already ran in
 * the middleware; sending is for admins, as on app/api/requests/send. Same checks in the same order.
 */
export async function asksAdmin(admin: SupabaseClient, userId: string): Promise<{ fundId: string } | NextResponse> {
  const writeCheck = await assertWriteAccess(admin, userId)
  if (writeCheck instanceof NextResponse) return writeCheck
  const { data: membership } = await admin.from('fund_members').select('fund_id, role').eq('user_id', userId).maybeSingle()
  if (!membership) return NextResponse.json({ error: 'No fund found' }, { status: 403 })
  if (membership.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  return { fundId: membership.fund_id }
}
