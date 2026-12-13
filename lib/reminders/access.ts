// Which reminder sources a member may see: the same list whats_due and the digest's Deadlines section
// cut to the member's access. One statement so the two never disagree.

import { hasAccess, type AccessContext } from '@/lib/access/effective'
import type { ReminderSource } from './types'

export const REMINDER_SOURCE_ACCESS: Record<ReminderSource, (access: AccessContext) => boolean> = {
  compliance: a => hasAccess(a, 'compliance', 'read'),
  asks_send: a => hasAccess(a, 'portfolio', 'read', 'asks'),
  asks_followup: a => hasAccess(a, 'portfolio', 'read', 'asks'),
  calls_due: a => hasAccess(a, 'lp_capital', 'read'),
  fees_due: a => hasAccess(a, 'accounting', 'read'),
  recurring_due: a => hasAccess(a, 'accounting', 'read'),
  admin_review: a => hasAccess(a, 'lp_capital', 'read', 'lp_tracking'),
  onboarding: a => hasAccess(a, 'lp_relations', 'read', 'lp_portal'),
}

export function reminderSourceVisible(access: AccessContext, source: ReminderSource): boolean {
  return REMINDER_SOURCE_ACCESS[source]?.(access) ?? false
}
