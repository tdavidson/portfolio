// What happens when someone presses Approve or Reject on a staged change in a Slack digest.
//
// The press is the linked member deciding, held to exactly the rules the Approvals page applies:
// the same pending-action service decides (lib/pending-actions/service.ts), so a member can only
// decide what they staged, an admin-only change needs an admin, the approver needs write in the
// change's entity, and publishing to LPs is never approved from here (it wants a second
// confirmation in the app). On top of that, Slack approvals must be switched on for the fund, the
// request must carry the fund's Slack signature, and the Slack user's email must still be the
// member's account email at the moment of the press.

import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAccessContext } from '@/lib/access/effective'
import { recordAudit } from '@/lib/audit/events'
import { withChangeSource } from '@/lib/audit/source'
import { approvePendingAction, rejectPendingAction, PendingActionServiceError } from '@/lib/pending-actions/service'
import { slackApi, slackRespond, type SlackConfig } from './client'
import { memberForSlackUser } from './links'
import { approvalBlockId, slackEscape } from '@/lib/digest/render'

export interface SlackBlockAction {
  type: 'block_actions'
  team?: { id?: string }
  user?: { id?: string }
  response_url?: string
  actions?: Array<{ action_id?: string; value?: string; block_id?: string }>
  message?: { blocks?: any[]; text?: string }
}

export type Decision = 'approve' | 'reject'

/** The decision a payload asks for, or null when it is not one of ours (Open is a plain link). */
export function decisionOf(payload: SlackBlockAction): { decision: Decision; actionId: string } | null {
  const a = payload.actions?.[0]
  if (!a || (a.action_id !== 'approve' && a.action_id !== 'reject')) return null
  const id = String(a.value ?? '')
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  return { decision: a.action_id, actionId: id }
}

/**
 * The message with the decided change's buttons swapped for a line saying what happened. Pure, so
 * tests pin it; the rest of the message (other changes, other sections) is left as it was.
 */
export function markDecided(blocks: any[] | undefined, actionId: string, line: string): any[] | null {
  if (!Array.isArray(blocks)) return null
  const target = approvalBlockId(actionId)
  let found = false
  const next = blocks.map(b => {
    if (b?.block_id !== target) return b
    found = true
    return { type: 'context', block_id: target, elements: [{ type: 'mrkdwn', text: line }] }
  })
  return found ? next : null
}

async function emailMatches(admin: SupabaseClient, config: SlackConfig, slackUserId: string, userId: string): Promise<boolean> {
  try {
    const [info, { data: { user } }] = await Promise.all([
      slackApi(config.botToken, 'users.info', { user: slackUserId }),
      admin.auth.admin.getUserById(userId),
    ])
    const slackEmail = String(info?.user?.profile?.email ?? '').trim().toLowerCase()
    const accountEmail = String(user?.email ?? '').trim().toLowerCase()
    return !!slackEmail && slackEmail === accountEmail && !info?.user?.deleted
  } catch {
    return false
  }
}

/**
 * Decide the change and tell Slack. Runs after the route has already answered Slack (which wants a
 * reply within three seconds); the outcome goes back through response_url.
 */
export async function handleDecision(
  admin: SupabaseClient,
  args: { fundId: string; config: SlackConfig; payload: SlackBlockAction; decision: Decision; actionId: string; origin: string },
): Promise<void> {
  const { fundId, config, payload, decision, actionId, origin } = args
  // `decided`: swap the change's buttons for the outcome. Otherwise only the presser sees the line
  // and the buttons stay, so they can try again or open the app.
  const respond = async (line: string, decided = false) => {
    if (!payload.response_url) return
    const blocks = decided ? markDecided(payload.message?.blocks, actionId, line) : null
    await slackRespond(payload.response_url, blocks
      ? { replace_original: true, text: payload.message?.text ?? 'Digest', blocks }
      : { replace_original: false, response_type: 'ephemeral', text: line })
      .catch(e => console.error('[slack] response failed:', e instanceof Error ? e.message : e))
  }

  if (!config.approvalsEnabled) return respond('Approving from Slack is turned off for this fund. Open Approvals in the app.')
  const teamId = payload.team?.id ?? ''
  const slackUserId = payload.user?.id ?? ''
  const member = await memberForSlackUser(admin, fundId, teamId, slackUserId)
  if (!member) return respond('Your Slack account is not linked to a member of this fund. Link it in Settings → Digests.')
  if (!(await emailMatches(admin, config, slackUserId, member.userId))) {
    return respond('Your Slack email no longer matches your account email, so this press was not accepted. Link Slack again in Settings → Digests.')
  }

  const principal = {
    userId: member.userId,
    fundId,
    role: member.role,
    access: await loadAccessContext(admin, fundId, member.userId, member.role),
    // A person pressing a button, like the app: never a script's key, so self-approval rules for keys
    // do not apply, and no executors are passed, so publishing to LPs stays in the app.
    credentialKind: 'cookie' as const,
    credentialId: `slack:${teamId}:${slackUserId}`,
  }

  try {
    await withChangeSource('api', async () => {
      if (decision === 'approve') await approvePendingAction(admin, principal, actionId, { origin })
      else await rejectPendingAction(admin, principal, actionId)
    })
    await recordAudit(admin, {
      fundId, vehicleId: null, actorId: member.userId, action: `pending_action.slack_${decision}`,
      subjectType: 'pending_action', subjectId: actionId, details: { via: 'slack', slackTeamId: teamId, slackUserId },
    }).catch(() => {})
    await respond(`${decision === 'approve' ? ':white_check_mark: Approved' : ':x: Rejected'} by <@${slackUserId}> from Slack.`, true)
  } catch (e) {
    const message = e instanceof PendingActionServiceError ? e.message : 'Something went wrong. Open Approvals in the app.'
    if (!(e instanceof PendingActionServiceError)) console.error('[slack] decision failed:', e instanceof Error ? e.message : e)
    // Already decided elsewhere: the buttons are stale, so they go.
    const settled = e instanceof PendingActionServiceError && (e.code === 'ACTION_NOT_PENDING' || e.code === 'NOT_FOUND')
    await respond(`:warning: ${slackEscape(message)}`, settled)
  }
}
