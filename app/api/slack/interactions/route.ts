import { NextResponse, after } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { slackConfigsForTeam, verifySlackSignature } from '@/lib/slack/client'
import { decisionOf, handleDecision, type SlackBlockAction } from '@/lib/slack/interactions'

// Approving runs the staged change, which can take as long as it does from the Approvals page.
export const maxDuration = 300

/**
 * Button presses from the fund's Slack app (its Interactivity request URL). Authenticated by the
 * fund's Slack signing secret, not a session: the route is in UNGATED_ROUTES for that reason, and
 * every decision then goes through the same pending-action service as the app (lib/slack/interactions.ts).
 *
 * Slack wants an answer within three seconds, so this verifies, answers 200 at once and decides the
 * change after the response, reporting back through the press's response_url.
 */
export async function POST(req: Request) {
  const raw = await req.text()
  if (raw.length > 100_000) return NextResponse.json({ error: 'Too large' }, { status: 413 })
  const params = new URLSearchParams(raw)
  let payload: SlackBlockAction
  try {
    payload = JSON.parse(params.get('payload') ?? '')
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }

  // The team in an unverified payload only says which funds' secrets to try; nothing is trusted
  // until one of them verifies the signature.
  const teamId = typeof payload?.team?.id === 'string' ? payload.team.id : ''
  if (!teamId) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const admin = createAdminClient()
  const headers = { timestamp: req.headers.get('x-slack-request-timestamp'), signature: req.headers.get('x-slack-signature') }
  const candidates = await slackConfigsForTeam(admin, teamId)
  const match = candidates.find(c => c.config.signingSecret && verifySlackSignature(c.config.signingSecret, headers, raw))
  if (!match) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (payload.type !== 'block_actions') return new NextResponse(null, { status: 200 })
  const decision = decisionOf(payload)
  // Open is a link button: Slack still reports the press, and there is nothing to do.
  if (!decision) return new NextResponse(null, { status: 200 })

  const origin = new URL(req.url).origin
  after(() => handleDecision(admin, { fundId: match.fundId, config: match.config, payload, origin, ...decision }))
  return new NextResponse(null, { status: 200 })
}
