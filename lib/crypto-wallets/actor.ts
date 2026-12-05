// Who is acting on wallets: from a web request, an MCP tool call, or the daily worker.

import type { SupabaseClient } from '@supabase/supabase-js'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import { entityScopeFor, loadEntityScope } from '@/lib/access/entity-scope'
import type { AccessContext } from '@/lib/access/effective'
import type { WalletActor } from './service'

/** The route preamble: the signed-in caller as a wallet actor, or the response that refuses them. */
export async function walletActorForRequest(need: 'read' | 'write'): Promise<{ admin: SupabaseClient; actor: WalletActor } | NextResponse> {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const gate = need === 'write' ? await assertWriteAccess(admin, user.id) : await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const scope = await loadEntityScope(admin, { fundId: gate.fundId, userId: user.id, role: gate.role })
  return { admin, actor: { fundId: gate.fundId, userId: user.id, scope, isAdmin: gate.role === 'admin', via: 'web' } }
}

/** An MCP or API tool call as a wallet actor. */
export async function walletActorForTool(admin: SupabaseClient, ctx: { access: AccessContext; userId: string | null; channel?: 'mcp' | 'api' }): Promise<WalletActor> {
  const scope = await entityScopeFor(admin, ctx.access)
  return { fundId: ctx.access.fundId, userId: ctx.userId, scope, isAdmin: ctx.access.role === 'admin', via: ctx.channel ?? 'mcp' }
}

/** The daily worker: every entity of one fund. */
export function systemWalletActor(fundId: string): WalletActor {
  return {
    fundId, userId: null, isAdmin: false, via: 'automatic',
    scope: { access: null as unknown as AccessContext, vehicleNames: null, writableNames: null, companyIds: null },
  }
}
