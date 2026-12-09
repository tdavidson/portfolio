import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { logActivity } from '@/lib/activity'
import { listContacts, parseContacts, parsePastedContacts, saveContacts } from '@/lib/companies/contacts'

/**
 * A company's contacts (lib/companies/contacts.ts). The company is read with the caller's own
 * client first, so RLS decides whether they may see it at all; contacts are then read and written
 * with the service role, scoped to that company.
 */
async function visibleCompany(companyId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const { data: company } = await supabase.from('companies').select('id, fund_id, holding_type').eq('id', companyId).maybeSingle()
  if (!company) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  return { user, company: company as { id: string; fund_id: string } }
}

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const v = await visibleCompany(id)
  if ('error' in v) return v.error
  try {
    return NextResponse.json({ contacts: await listContacts(createAdminClient(), v.company.fund_id, id) })
  } catch (err) {
    console.error('[company-contacts]', err)
    return NextResponse.json({ error: 'Could not load contacts. The 20261209180000 migration may not be applied yet.' }, { status: 500 })
  }
}

/** Replace the list: { contacts: [...] }, or add pasted rows: { pasted: "name, email, title\n..." }. */
export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params
  const v = await visibleCompany(id)
  if ('error' in v) return v.error
  const admin = createAdminClient()
  const writeCheck = await assertWriteAccess(admin, v.user.id)
  if (writeCheck instanceof NextResponse) return writeCheck

  const body = await req.json().catch(() => null) as { contacts?: unknown; pasted?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Invalid body' }, { status: 400 })

  let input: unknown = body.contacts
  let skipped: string[] = []
  if (typeof body.pasted === 'string') {
    const current = await listContacts(admin, v.company.fund_id, id)
    const pasted = parsePastedContacts(body.pasted)
    skipped = pasted.skipped
    const byEmail = new Map(current.map(c => [c.email, c]))
    for (const c of pasted.contacts) byEmail.set(c.email, { ...byEmail.get(c.email), ...c, isPrimary: byEmail.get(c.email)?.isPrimary ?? false })
    input = [...byEmail.values()]
  }
  const parsed = parseContacts(input)
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  try {
    const contacts = await saveContacts(admin, v.company.fund_id, id, parsed.value)
    logActivity(admin, v.company.fund_id, v.user.id, 'company.contacts_save', { companyId: id, count: contacts.length })
    return NextResponse.json({ contacts, ...(skipped.length ? { skipped } : {}) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not save contacts.' }, { status: 400 })
  }
}
