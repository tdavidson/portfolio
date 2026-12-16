import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { loadEntityScopeForUser } from '@/lib/access/entity-scope'
import { deleteCompanyNote, editCompanyNote } from '@/lib/notes/edit'
import { outcomeResponse } from '@/lib/service-outcome'

// Edit (author only) and delete (author or admin) a note on a company. Shared with the
// edit_company_note and delete_company_note tools (lib/notes/edit.ts).

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ id: string; noteId: string }> }
) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const body = await req.json().catch(() => ({}))
  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return outcomeResponse(await editCompanyNote(admin, {
    noteId: params.noteId, companyId: params.id, userId: user.id, userEmail: user.email, content: body?.content, scope,
  }))
}

export async function DELETE(
  _req: NextRequest,
  props: { params: Promise<{ id: string; noteId: string }> }
) {
  const params = await props.params;
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const scope = await loadEntityScopeForUser(admin, user.id)
  if (!scope) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return outcomeResponse(await deleteCompanyNote(admin, {
    noteId: params.noteId, companyId: params.id, userId: user.id, isAdmin: scope.access.role === 'admin', scope,
  }))
}
