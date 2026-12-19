import { after, NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { hashSubmissionToken } from '@/lib/deals/submission-token'
import { parseIntakeBody, MAX_INTAKE_BYTES } from '@/lib/deals/intake/mapping'
import { processIntakeEvent, receiveIntake } from '@/lib/deals/intake/service'
import { rateLimit } from '@/lib/rate-limit'

/**
 * An intake webhook: another tool posts a deal here as JSON (or a form post), and it enters deal
 * flow like a forwarded pitch: analysed, screened with the fund's skill, owned by the team member
 * it names or the source's default owner. Sources are made in Settings → Deal screening → Intake
 * webhooks (or with deals_intake_source_save); the path token is the credential, stored hashed.
 *
 * Answers at once (202) and makes the deal after the response, so a sender with a short timeout
 * does not retry a post that worked. A post carrying the same unique id as an earlier one is
 * acknowledged and ignored.
 */

export const maxDuration = 300

export async function POST(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  if (!token || token.length < 16) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Per source, not per address: a sender posts from a pool of addresses. Generous, since a
  // backfill can send a few hundred at once, but enough to stop a leaked URL being used as a hose.
  const limited = await rateLimit({ key: `intake:${hashSubmissionToken(token).slice(0, 24)}`, limit: 500, windowSeconds: 3600 })
  if (limited) return limited

  const length = Number(req.headers.get('content-length') ?? 0)
  if (length > MAX_INTAKE_BYTES) return NextResponse.json({ error: 'The payload is too large (1 MB at most).' }, { status: 413 })
  const raw = await req.text()
  const parsed = parseIntakeBody(raw, req.headers.get('content-type') ?? '')
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const admin = createAdminClient()
  const out = await receiveIntake(admin, token, parsed.payload)
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status })
  if ('duplicate' in out.value && out.value.duplicate) {
    return NextResponse.json({ ok: true, duplicate: true })
  }
  const received = out.value
  const work = processIntakeEvent(admin, received)
  try { after(() => work) } catch { /* outside a request: the promise runs anyway */ }
  return NextResponse.json({ ok: true, received: true, id: received.eventId }, { status: 202 })
}

/** A sender checking the URL before it saves it: says whether it is active, nothing more. */
export async function GET(_req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const admin = createAdminClient()
  const { data } = await (admin as any).from('deal_intake_sources').select('active').eq('token_hash', hashSubmissionToken(token ?? '')).maybeSingle()
  if (!data || !(data as any).active) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json({ ok: true, active: true })
}
