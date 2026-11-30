// Handlers for the FUND CONNECTION pair tools (fund-connection-tools-manifest.ts). Each acts as the
// caller's own fund only and calls the functions the Settings routes call (lib/fund-connections), so
// the same rules apply: a new pair names their investor by a suggested id or an exact name, never an
// id we were never shown, and each side approves for itself.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { approvePairs, connectionPairs, listConnections, removePair, type ConnectionView, type PairRequest } from '@/lib/fund-connections'
import { rateLimit } from '@/lib/rate-limit'
import { requireUser } from './deals-tools'
import { resolveInvestor } from './lp-record-tools'

/** The active connection a call names (the other fund's name, or the id), or the only one. */
export async function resolveConnection(admin: SupabaseClient, fundId: string, ref?: unknown): Promise<ConnectionView> {
  const active = (await listConnections(admin, fundId)).filter(c => c.status === 'active')
  if (active.length === 0) throw new Error('This fund has no active connection to another fund. Connect one in Settings → Fund connections.')
  const want = typeof ref === 'string' ? ref.trim() : ''
  if (!want) {
    if (active.length === 1) return active[0]
    throw new Error(`This fund has ${active.length} connections; name one: ${active.map(c => c.otherFundName).join(', ')}.`)
  }
  const hit = active.find(c => c.id === want) ?? active.filter(c => c.otherFundName.trim().toLowerCase() === want.toLowerCase())[0]
  if (!hit) throw new Error(`No active connection to "${want}". Connected funds: ${active.map(c => c.otherFundName).join(', ')}.`)
  return hit
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** One requested pair as lib/fund-connections takes it: their side by id when it is one, else by exact name. */
export function toPairRequest(ourInvestorId: string, theirs: unknown): PairRequest {
  const t = typeof theirs === 'string' ? theirs.trim() : ''
  if (!t) return { ourInvestorId }
  return UUID.test(t) ? { ourInvestorId, theirInvestorId: t } : { ourInvestorId, theirMatch: t }
}

export const FUND_CONNECTION_HANDLERS: Record<string, AgentToolHandler> = {
  fund_connection_pairs: async ({ admin, fundId }: AgentToolContext, input: any) => {
    const all = await listConnections(admin, fundId)
    const named = typeof input?.connection === 'string' && input.connection.trim()
    const shown = named ? [await resolveConnection(admin, fundId, input.connection)] : all.filter(c => c.status === 'active')
    const detail = await Promise.all(shown.map(async c => ({
      connection: { id: c.id, otherFund: c.otherFundName, status: c.status, pairs: c.pairs },
      ...(await connectionPairs(admin, { fundId, connectionId: c.id })),
    })))
    return {
      connections: all.map(c => ({ id: c.id, otherFund: c.otherFundName, status: c.status, direction: c.direction, pairs: c.pairs })),
      active: detail,
      note: 'A pair counts once both funds approve it (approved: true). pair_connected_investors proposes or approves; theirs takes an id from suggestions or pairs, or their exact name.',
    }
  },

  pair_connected_investors: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const uid = requireUser(userId)
    const list = Array.isArray(input?.pairs) ? input.pairs : []
    if (list.length === 0) throw new Error('Pass pairs: [{ ours, theirs }].')
    if (list.length > 200) throw new Error('At most 200 pairs per call.')
    const connection = await resolveConnection(admin, fundId, input?.connection)
    // Each answer says whether a name is one of the other fund's LPs: metered with the Settings route.
    const limited = await rateLimit({ key: `fund-connection-pairs:${fundId}`, limit: 30, windowSeconds: 3600 })
    if (limited) throw new Error('Too many pairing requests this hour. Try again later.')

    const requests: PairRequest[] = []
    const ourNames = new Map<string, string>()
    const unresolved: { ours: string; reason: string }[] = []
    for (const p of list) {
      try {
        const ours = await resolveInvestor(admin, fundId, String(p?.ours ?? ''))
        ourNames.set(ours.id, ours.name)
        requests.push(toPairRequest(ours.id, p?.theirs))
      } catch (e) {
        unresolved.push({ ours: String(p?.ours ?? ''), reason: (e as Error).message })
      }
    }
    const out = requests.length
      ? await approvePairs(admin, { fundId, userId: uid, connectionId: connection.id, requests })
      : { changed: 0, skipped: [] }
    return {
      connection: connection.otherFundName,
      changed: out.changed,
      skipped: [
        ...unresolved,
        ...out.skipped.map(s => ({ ours: ourNames.get(s.ourInvestorId) ?? s.ourInvestorId, reason: s.reason })),
      ],
      next: 'Each new pair counts once the other fund\'s admin approves it too (fund_connection_pairs shows who has).',
    }
  },

  unpair_connected_investors: async ({ admin, fundId, userId }: AgentToolContext, input: any) => {
    const uid = requireUser(userId)
    const connection = await resolveConnection(admin, fundId, input?.connection)
    const ours = await resolveInvestor(admin, fundId, String(input?.investor ?? ''))
    const { pairs } = await connectionPairs(admin, { fundId, connectionId: connection.id })
    const pair = pairs.find(p => p.ours.id === ours.id)
    if (!pair) throw new Error(`${ours.name} is not in a pair on the connection to ${connection.otherFundName}.`)
    await removePair(admin, { fundId, userId: uid, connectionId: connection.id, linkId: pair.id })
    return { connection: connection.otherFundName, removed: { ours: ours.name, theirs: pair.theirs.name } }
  },
}
