import type { SupabaseClient } from '@supabase/supabase-js'
import type { EntityScope } from '@/lib/access/entity-scope'
import { scopeNotesQuery } from './entity'

// A company's notes as its page shows them: the notes written on it and the notes elsewhere that
// @mention it, each only where the caller may read it (lib/notes/entity.ts), oldest first, with the
// author's name and email and whether the caller has read it. Shared by GET
// /api/companies/[id]/notes and the company_notes tool.

export interface CompanyNote {
  id: string
  content: string
  userId: string
  userName: string | null
  userEmail: string
  /** The company the note was written on: this one, or another that @mentions it. */
  companyId: string | null
  mentionedUserIds: string[]
  vehicleId: string | null
  isRead: boolean
  createdAt: string
  edited: boolean
}

type NoteRow = {
  id: string; content: string; user_id: string; company_id: string | null; vehicle_id?: string | null
  mentioned_user_ids: string[] | null; created_at: string; updated_at: string
}

export async function listCompanyNotes(
  admin: SupabaseClient,
  opts: { fundId: string; companyId: string; userId: string; scope: Pick<EntityScope, 'access' | 'companyIds'> },
): Promise<{ notes: CompanyNote[] } | { error: { message: string } }> {
  const { fundId, companyId, userId, scope } = opts
  const { data: directNotes, error: directError } = await scopeNotesQuery((admin as any)
    .from('company_notes')
    .select('*')
    .eq('company_id', companyId), scope)
    .order('created_at', { ascending: true }) as { data: NoteRow[] | null; error: { message: string } | null }
  if (directError) return { error: directError }

  const { data: taggedNotes } = await scopeNotesQuery((admin as any)
    .from('company_notes')
    .select('*')
    .eq('fund_id', fundId)
    .contains('mentioned_company_ids', [companyId]), scope)
    .order('created_at', { ascending: true }) as { data: NoteRow[] | null }

  const seen = new Set<string>()
  const notes: NoteRow[] = []
  for (const n of [...(directNotes ?? []), ...(taggedNotes ?? [])]) {
    if (seen.has(n.id)) continue
    seen.add(n.id)
    notes.push(n)
  }
  notes.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())

  const readSet = new Set<string>()
  const noteIds = notes.map(n => n.id)
  if (noteIds.length > 0) {
    const { data: reads } = await (admin as any)
      .from('note_reads')
      .select('note_id')
      .eq('user_id', userId)
      .in('note_id', noteIds) as { data: { note_id: string }[] | null }
    for (const r of reads ?? []) readSet.add(r.note_id)
  }

  const { data: members } = await admin
    .from('fund_members')
    .select('user_id, display_name')
    .eq('fund_id', fundId) as { data: { user_id: string; display_name: string | null }[] | null }
  const nameMap = new Map((members ?? []).map(m => [m.user_id, m.display_name]))

  const emailCache = new Map<string, string>()
  const result: CompanyNote[] = []
  for (const note of notes) {
    if (!emailCache.has(note.user_id)) {
      const { data: { user: author } } = await admin.auth.admin.getUserById(note.user_id)
      emailCache.set(note.user_id, author?.email ?? 'Unknown')
    }
    result.push({
      id: note.id,
      content: note.content,
      userId: note.user_id,
      userName: nameMap.get(note.user_id) || null,
      userEmail: emailCache.get(note.user_id)!,
      companyId: note.company_id,
      mentionedUserIds: note.mentioned_user_ids ?? [],
      vehicleId: note.vehicle_id ?? null,
      isRead: note.user_id === userId || readSet.has(note.id),
      createdAt: note.created_at,
      edited: note.updated_at !== note.created_at,
    })
  }
  return { notes: result }
}
