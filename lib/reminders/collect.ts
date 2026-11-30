import { complianceReminders, type ComplianceData } from './sources/compliance'
import { asksSendReminders, type AsksData } from './sources/asks-send'
import { asksFollowupReminders } from './sources/asks-followup'
import { callsDueReminders, type CallsData } from './sources/calls'
import { onboardingReminders, type OnboardingData } from './sources/onboarding'
import { feeDueReminders, type FeesData } from './sources/fees'
import { recurringDueReminders, type RecurringData } from './sources/recurring'
import { adminReviewReminders, type AdminReviewData } from './sources/admin-review'
import type { ReminderItem } from './types'

export interface FundReminderData {
  compliance: ComplianceData
  asks: AsksData
  calls: CallsData
  /** Absent when no vehicle has a stored fee schedule. */
  fees?: FeesData
  /** Absent when no recurring journal entry is due or drafted. */
  recurring?: RecurringData
  /** Absent when every vehicle with an administrator is signed off for the last quarter-end. */
  adminReviews?: AdminReviewData
  /** Absent on a fund with the LP portal off. */
  onboarding?: OnboardingData
}

/** Every open reminder for one fund as of `today`, earliest due first. Pure. */
export function collectReminders(data: FundReminderData, today: string): ReminderItem[] {
  return [
    ...complianceReminders(data.compliance, today),
    ...asksSendReminders(data.asks, today),
    ...asksFollowupReminders(data.asks, today),
    ...callsDueReminders(data.calls, today),
    ...(data.fees ? feeDueReminders(data.fees, today) : []),
    ...(data.recurring ? recurringDueReminders(data.recurring, today) : []),
    ...(data.adminReviews ? adminReviewReminders(data.adminReviews, today) : []),
    ...(data.onboarding ? onboardingReminders(data.onboarding, today) : []),
  ].sort((a, b) => a.dueDate.localeCompare(b.dueDate))
}
