import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { getLetter } from '@/lib/lp-letters/service'
import { latestVerification, letterTextHash, verifyLetter } from '@/lib/letter-verification/store'

// A letter's verification (lib/letter-verification): its text checked against the frozen figure set.
// LP relations under the LP letters switch (route-domains.ts). A run changes no letter, so the POST is
// read level, like the review.
//
//   GET                                   → { verification, current } (the latest, and whether it checked the saved text)
//   POST { text?, narrative_findings? }   → run it on the saved letter (or the text given) and log it

async function resolve(id: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const admin = createAdminClient()
  const { data: membership } = await admin.from('fund_members').select('fund_id').eq('user_id', user.id).maybeSingle()
  if (!membership) return { error: NextResponse.json({ error: 'No fund found' }, { status: 403 }) }
  const fundId = membership.fund_id as string
  const scope = await loadEntityScopeForUser(admin, user.id)
  const found = await getLetter(admin, fundId, scope ? scope.vehicleNames : [], id)
  const letter = found.ok ? found.value : null
  if (!letter) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  return { admin, user, fundId, letter }
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const r = await resolve((await props.params).id)
  if ('error' in r) return r.error
  const v = await latestVerification(r.admin, r.fundId, r.letter.id)
  return NextResponse.json({ verification: v, current: !!v && v.textHash === letterTextHash(r.letter.full_draft) })
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const r = await resolve((await props.params).id)
  if ('error' in r) return r.error
  const body = await req.json().catch(() => ({}))
  try {
    const out = await verifyLetter(r.admin, { fundId: r.fundId, userId: r.user.id }, r.letter, {
      text: typeof body?.text === 'string' ? body.text : null,
      narrative: 'fund_model',
      narrativeFindings: Array.isArray(body?.narrative_findings) ? body.narrative_findings : null,
    })
    if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status })
    return NextResponse.json({ verification: out.value, current: out.value.textHash === letterTextHash(r.letter.full_draft) })
  } catch (err) {
    console.error('[lp-letters] Verify error:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not verify this letter.' }, { status: 500 })
  }
}
