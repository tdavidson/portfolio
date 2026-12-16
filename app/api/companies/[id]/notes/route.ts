import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { dbError } from '@/lib/api-error'
import { parseGroupMentions } from '@/lib/notes/mentions'
import { createCompanyNote } from '@/lib/notes/create'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { listCompanyNotes } from '@/lib/notes/list'

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()

  // Verify company exists and user has access
  const { data: company } = await supabase
    .from('companies')
    .select('id, fund_id')
    .eq('id', params.id)
    .maybeSingle() as { data: { id: string; fund_id: string } | null }

  if (!company) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Notes directly on this company OR mentioning it via @tag — either way only notes the caller may
  // read (their entity's, and about a company of theirs): a note about ANOTHER company that
  // @mentions this one is that note's entity's, not this page's (lib/notes/list.ts).
  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return NextResponse.json([])
  const listed = await listCompanyNotes(admin, { fundId: company.fund_id, companyId: params.id, userId: user.id, scope })
  if ('error' in listed) return dbError(listed.error as any, 'companies-id-notes')
  // The page's shape, as before: the note's own company is not part of it.
  const result = listed.notes.map(({ companyId: _companyId, ...note }) => note)
  return NextResponse.json(result)
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const body = await req.json()
  const { content, vehicleId: requestedVehicle } = body

  if (!content?.trim()) {
    return NextResponse.json({ error: 'Content is required' }, { status: 400 })
  }

  // Get the company's fund_id
  const { data: company } = await supabase
    .from('companies')
    .select('fund_id, name')
    .eq('id', params.id)
    .maybeSingle() as { data: { fund_id: string; name: string } | null }

  if (!company) return NextResponse.json({ error: 'Company not found' }, { status: 404 })

  const noteScope = await loadEntityScopeForUser(admin, user.id)
  if (!noteScope) return NextResponse.json({ error: 'No fund found' }, { status: 403 })
  const created = await createCompanyNote(admin, {
    scope: noteScope,
    userId: user.id,
    userEmail: user.email,
    company: { id: params.id, fund_id: company.fund_id, name: company.name },
    content,
    vehicleId: requestedVehicle,
    insertWith: supabase as any,
  })
  if (!created.ok) {
    if (created.dbError) return dbError(created.dbError as any, 'company-notes')
    return NextResponse.json({ error: created.error, ...(created.code ? { code: created.code } : {}) }, { status: created.status })
  }
  const { note, mentionedUserIds } = created
  const entity = { vehicleId: created.vehicleId }
  const membership = { display_name: created.authorName }

  return NextResponse.json({
    id: note.id,
    content: note.content,
    userId: note.user_id,
    userName: membership?.display_name || null,
    userEmail: user.email ?? 'Unknown',
    mentionedUserIds,
    vehicleId: entity.vehicleId,
    isRead: true,
    createdAt: note.created_at,
    edited: false,
  })
}
