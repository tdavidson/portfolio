// The signed-in member for the digest Settings routes: their own data, so any member may call them
// (route-domains level 'any'); each event is still cut to their access.

import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { DigestSettingsError } from './settings'
import type { DigestMemberRef } from './member-service'

export async function digestMember(): Promise<{ admin: ReturnType<typeof createAdminClient>; member: DigestMemberRef } | NextResponse> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const { data: m } = await admin.from('fund_members').select('fund_id, role').eq('user_id', user.id).maybeSingle()
  if (!m) return NextResponse.json({ error: 'No fund found' }, { status: 403 })
  return { admin, member: { fundId: m.fund_id, userId: user.id, role: m.role } }
}

export function digestError(e: unknown, what: string): NextResponse {
  if (e instanceof DigestSettingsError) return NextResponse.json({ error: e.message }, { status: 400 })
  console.error(`[digests] ${what}:`, e instanceof Error ? e.message : e)
  return NextResponse.json({ error: `Could not ${what}.` }, { status: 500 })
}
