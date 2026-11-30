import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getUser } from '@/lib/supabase/server'
import { resolvePageAccess, canViewPage } from '@/lib/access/page-gate'
import { ReconciliationView } from './view'

export const metadata: Metadata = { title: 'Reconciliation' }

/**
 * Where every vehicle stands on checking its administrator for a quarter-end: figures in,
 * reviewed, breaks open, signed off (lib/statement-review/status.ts). Gated like LP capital
 * accounts, on the fund's lp_tracking switch and the caller's lp_capital grant; the API it calls
 * narrows the vehicles to the caller's entities.
 */
export default async function ReconciliationPage() {
  const user = await getUser()
  if (!user) redirect('/auth')
  const page = await resolvePageAccess(user.id)
  if (!page || !canViewPage(page, 'lp_capital', 'lp_tracking')) redirect('/dashboard')
  return (
    <div className="px-4 md:pl-8 md:pr-4 pt-4 md:pt-6 pb-8 w-full">
      <ReconciliationView />
    </div>
  )
}
