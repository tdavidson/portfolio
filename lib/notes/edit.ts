import type { SupabaseClient } from '@supabase/supabase-js'
import type { EntityScope } from '@/lib/access/entity-scope'
import { done, fail, dbFail, type Outcome } from '@/lib/service-outcome'
import { noteVisible } from './entity'

// Editing and deleting a note on a company, shared by PATCH and DELETE
// /api/companies/[id]/notes/[noteId] and the edit_company_note and delete_company_note tools.
// Only the author edits a note; the author or an admin deletes one. A note the caller may not read
// (another entity's) is not found, as RLS answers the page.

type NoteRow = { id: string; user_id: string; fund_id: string; company_id: string | null; vehicle_id?: string | null }

async function findNote(
  admin: SupabaseClient, opts: { noteId: string; companyId: string; scope: Pick<EntityScope, 'access' | 'companyIds'> },
): Promise<NoteRow | null> {
  const { data } = await (admin as any)
    .from('company_notes')
    .select('id, user_id, fund_id, company_id, vehicle_id')
    .eq('id', opts.noteId)
    .eq('company_id', opts.companyId)
    .eq('fund_id', opts.scope.access.fundId)
    .maybeSingle() as { data: NoteRow | null }
  return data && noteVisible(data, opts.scope) ? data : null
}

export interface EditedNote {
  id: string; content: string; userId: string; userName: string | null; userEmail: string; createdAt: string; edited: boolean
}

export async function editCompanyNote(
  admin: SupabaseClient,
  opts: { noteId: string; companyId: string; userId: string; userEmail?: string | null; content: unknown; scope: Pick<EntityScope, 'access' | 'companyIds'> },
): Promise<Outcome<EditedNote>> {
  const content = typeof opts.content === 'string' ? opts.content.trim() : ''
  if (!content) return fail(400, 'Content is required')
  const note = await findNote(admin, opts)
  if (!note) return fail(404, 'Not found')
  if (note.user_id !== opts.userId) return fail(403, 'You can only edit your own notes')

  const { data: updated, error } = await (admin as any)
    .from('company_notes')
    .update({ content, updated_at: new Date().toISOString() })
    .eq('id', note.id)
    .select('id, content, user_id, created_at, updated_at')
    .single() as { data: { id: string; content: string; user_id: string; created_at: string; updated_at: string } | null; error: { message: string } | null }
  if (error || !updated) return dbFail(error ?? { message: 'Failed to update' }, 'company-notes')

  const { data: membership } = await admin
    .from('fund_members')
    .select('display_name')
    .eq('fund_id', note.fund_id)
    .eq('user_id', opts.userId)
    .maybeSingle() as { data: { display_name: string | null } | null }

  return done({
    id: updated.id,
    content: updated.content,
    userId: updated.user_id,
    userName: membership?.display_name || null,
    userEmail: opts.userEmail ?? 'Unknown',
    createdAt: updated.created_at,
    edited: updated.updated_at !== updated.created_at,
  })
}

export async function deleteCompanyNote(
  admin: SupabaseClient,
  opts: { noteId: string; companyId: string; userId: string; isAdmin: boolean; scope: Pick<EntityScope, 'access' | 'companyIds'> },
): Promise<Outcome<{ success: true }>> {
  const note = await findNote(admin, opts)
  if (!note) return fail(404, 'Not found')
  if (note.user_id !== opts.userId && !opts.isAdmin) return fail(403, 'Only the author or an admin can delete this note')
  const { error } = await (admin as any).from('company_notes').delete().eq('id', note.id)
  if (error) return dbFail(error, 'companies-id-notes-noteId')
  return done({ success: true as const })
}
