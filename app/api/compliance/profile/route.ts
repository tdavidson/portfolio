import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { assertWriteAccess } from '@/lib/api-helpers'
import { rateLimit } from '@/lib/rate-limit'
import { dbError } from '@/lib/api-error'
import { profileFromBody, saveComplianceProfile } from '@/lib/compliance/profile'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const limited = await rateLimit({ key: `compliance-profile:${user.id}`, limit: 20, windowSeconds: 60 })
  if (limited) return limited

  const admin = createAdminClient()
  const writeCheck = await assertWriteAccess(admin, user.id)
  if (writeCheck instanceof NextResponse) return writeCheck
  const { fundId } = writeCheck

  const body = await req.json()
  const result = await saveComplianceProfile(admin, fundId, user.id, profileFromBody(body ?? {}))
  if ('error' in result) return dbError(result.error, 'compliance-profile')
  return NextResponse.json(result.data)
}
