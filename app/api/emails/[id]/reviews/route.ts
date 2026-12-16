import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertReadAccess, assertWriteAccess } from '@/lib/api-helpers'
import type { ParsingReview, Company, Metric, InboundEmail } from '@/lib/types/database'
import { dbError } from '@/lib/api-error'
import { hasAccess, loadAccessContext } from '@/lib/access/effective'
import { isFundReviewType } from '@/lib/portfolio/fof-review-types'
import { resolveEmailReviews } from '@/lib/review/email-bulk'
import { outcomeResponse } from '@/lib/service-outcome'

type ReviewRow = Pick<
  ParsingReview,
  'id' | 'issue_type' | 'extracted_value' | 'context_snippet' | 'created_at'
> & {
  companies: Pick<Company, 'id' | 'name'> | null
  metrics: Pick<Metric, 'id' | 'name' | 'unit' | 'value_type'> | null
  inbound_emails: Pick<InboundEmail, 'id' | 'subject' | 'received_at' | 'from_address'> & {
    diligence_deal_id: string | null
  } | null
}

// GET — returns unresolved reviews for a specific email
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // A fund review writes the fund register, the investments feature's: hidden below that read.
  const admin = createAdminClient()
  const gate = await assertReadAccess(admin, user.id)
  if (gate instanceof NextResponse) return gate
  const access = await loadAccessContext(admin, gate.fundId, gate.userId, gate.role)
  const fundReadable = hasAccess(access, 'portfolio', 'read', 'investments')

  const { data, error } = await supabase
    .from('parsing_reviews')
    .select(`
      id, issue_type, extracted_value, context_snippet, created_at,
      companies ( id, name ),
      metrics ( id, name, unit, value_type ),
      inbound_emails ( id, subject, received_at, from_address, diligence_deal_id )
    `)
    .eq('email_id', params.id)
    .is('resolution', null)
    .order('created_at', { ascending: false })

  if (error) return dbError(error, 'emails-id-reviews')

  const rows = ((data ?? []) as unknown as ReviewRow[]).filter(r => fundReadable || !isFundReviewType(r.issue_type))

  const items = rows.map(r => ({
    id: r.id,
    issue_type: r.issue_type,
    extracted_value: r.extracted_value,
    context_snippet: r.context_snippet,
    created_at: r.created_at,
    company: r.companies ?? null,
    metric: r.metrics ?? null,
    email: r.inbound_emails ?? null,
  }))

  const counts: Record<string, number> = {}
  for (const item of items) {
    counts[item.issue_type] = (counts[item.issue_type] ?? 0) + 1
  }

  return NextResponse.json({ total: items.length, counts, items })
}

// POST — { action: 'approve_all' | 'dismiss_all' }: every open review on this email the caller may
// see, at once (lib/review/email-bulk.ts, shared with the resolve_email_reviews tool).
export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const body = await req.json().catch(() => ({}))
  const access = await loadAccessContext(admin, writeCheck.fundId, writeCheck.userId, writeCheck.role)
  return outcomeResponse(await resolveEmailReviews(admin, { fundId: writeCheck.fundId, access, reader: supabase as any }, params.id, String(body?.action ?? '')))
}
