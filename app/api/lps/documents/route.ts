import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess, assertReadAccess } from '@/lib/api-helpers'
import { deleteLpDocument, listLpDocuments, recordLpDocument } from '@/lib/lps/documents'
import { outcomeResponse } from '@/lib/service-outcome'
import { loadLpScope } from '@/lib/access/lp-scope'

/**
 * Admin-only LP document management (gap 2).
 *
 *   GET  → the fund's documents (with their per-investor assignments).
 *   POST { title, file_name, storage_path, mime_type?, size_bytes?, scope, lp_investor_ids?, vehicle?, index? }
 *        → record an uploaded file. scope 'fund' = all LPs; 'investor' = the
 *          listed investors only (verified to belong to this fund); 'vehicle' =
 *          every investor in the named investment vehicle (portfolio_group),
 *          resolved now and stored as an investor share tagged with the vehicle.
 *   DELETE ?id=... → remove the row, its shares, and the storage object.
 */

export async function GET() {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await assertReadAccess(admin, user.id)
  if (access instanceof NextResponse) return access

  // Fund-wide documents, and those shared with an investor the caller can see (lib/lps/documents.ts).
  const lp = await loadLpScope(admin, access)
  return outcomeResponse(await listLpDocuments(admin, access.fundId, { investorIds: lp.investorIds, vehicleNames: lp.scope.vehicleNames }), documents => ({ documents }))
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck
  if (writeCheck.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

  // Record, share as scoped, scan and index: lib/lps/documents.ts, which `lp_add_document` calls too.
  const body = await req.json().catch(() => ({}))
  return outcomeResponse(await recordLpDocument(admin, { fundId: writeCheck.fundId, userId: user.id }, body))
}

export async function DELETE(req: NextRequest) {
  const supabase = await createClient()
  const admin = createAdminClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck
  if (writeCheck.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

  const id = new URL(req.url).searchParams.get('id') ?? ''
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

  return outcomeResponse(await deleteLpDocument(admin, writeCheck.fundId, id), () => ({ ok: true }))
}
