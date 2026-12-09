// Handlers for the weekly digest (digest-tools-manifest.ts).

import type { AgentToolContext, AgentToolHandler } from '@/lib/accounting/agent-tools'
import { isEmptyDigest, loadDigest } from '@/lib/digest/weekly'

async function role(ctx: AgentToolContext, userId: string): Promise<string> {
  const { data } = await (ctx.admin as any).from('fund_members').select('role').eq('fund_id', ctx.fundId).eq('user_id', userId).maybeSingle()
  if (!data) throw new Error('This credential is not a member of the fund.')
  return data.role
}

export const DIGEST_HANDLERS: Record<string, AgentToolHandler> = {
  weekly_digest: async (ctx: AgentToolContext) => {
    if (!ctx.userId) throw new Error('The digest is per person; this credential has no user.')
    const [{ data: pref }, r] = await Promise.all([
      (ctx.admin as any).from('note_notification_preferences').select('weekly_digest, last_digest_sent_on')
        .eq('fund_id', ctx.fundId).eq('user_id', ctx.userId).maybeSingle(),
      role(ctx, ctx.userId),
    ])
    const content = await loadDigest(ctx.admin, { fundId: ctx.fundId, userId: ctx.userId, role: r })
    return {
      subscribed: pref?.weekly_digest === true,
      lastSentOn: pref?.last_digest_sent_on ?? null,
      thisWeek: content,
      empty: !content || isEmptyDigest(content),
    }
  },

  set_weekly_digest: async (ctx: AgentToolContext, input: any) => {
    if (!ctx.userId) throw new Error('The digest is per person; this credential has no user.')
    if (typeof input?.enabled !== 'boolean') throw new Error('enabled must be true or false.')
    await role(ctx, ctx.userId)
    const { error } = await (ctx.admin as any).from('note_notification_preferences').upsert(
      { user_id: ctx.userId, fund_id: ctx.fundId, weekly_digest: input.enabled, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,fund_id' },
    )
    if (error) throw new Error(`The digest setting could not be saved: ${error.message}`)
    return { subscribed: input.enabled, note: input.enabled ? 'The digest goes out on Mondays when there is something new.' : 'No more weekly digests.' }
  },
}
