// Publishing capital account statements to the partners' LP portals, staged from a chat
// (publish_lp_statements) and approved by an admin, as the Statements page's publish is admin-only.
//
// As the notices (call-notices.ts): the chat shows preview_lp_statements_publish first and stages
// with its previewToken; an admin approves it in the app or from their own chat on an explicit yes.
// The executor that renders the statements runs only where Chromium ships: the browser's approve
// route (lp-statements-publish.ts) or, from a chat, app/api/agent/call-notices/publish. A script's
// key supplies none and is refused.

import type { ActionDeps, PreviewResult } from './types'
import { resolveVehicle } from '@/lib/accounting/vehicle-resolver'
import { describeStatementPublish, reviewStatementPublish } from '@/lib/accounting/lp-statement-publish-review'
import { CONFIRM_IN_APP_MESSAGE } from './call-notices'

export interface PublishLpStatementsInput {
  vehicle?: string
  preset?: string | null
  start?: string | null
  end?: string | null
  basis?: string | null
  lpEntityIds?: string[] | null
  /** Publish an interim statement for a period not yet closed and approved. Recorded in the audit trail. */
  force?: boolean
  previewToken: string
}

export const STALE_STATEMENT_PREVIEW_MESSAGE =
  'These statements have changed since they were previewed (the period, the basis, a partner or their capital figures). ' +
  'Nothing was published. Reject this, preview the statements again and stage a new request.'

export const statementRequestOf = (input: PublishLpStatementsInput) => ({
  preset: input.preset ?? null, start: input.start ?? null, end: input.end ?? null, basis: input.basis ?? undefined,
  lpEntityIds: input.lpEntityIds ?? null, force: input.force === true,
})

export async function previewPublishLpStatements(deps: ActionDeps, input: PublishLpStatementsInput): Promise<PreviewResult> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  const out = await reviewStatementPublish(deps.admin, { fundId: deps.fundId, group }, statementRequestOf(input))
  if (!out.ok) {
    return {
      summary: `Publish capital account statements on ${group} that can no longer be published as asked.`,
      details: { vehicle: group, flags: [{ code: 'not_publishable', severity: 'blocker', message: out.error }] },
    }
  }
  const review = out.value
  const flags = input.previewToken === review.previewToken
    ? review.flags
    : [{ code: 'changed_since_preview', severity: 'blocker' as const, message: STALE_STATEMENT_PREVIEW_MESSAGE }, ...review.flags]
  return {
    summary: describeStatementPublish(review),
    details: {
      vehicle: group, period: review.period, basis: review.basis, force: review.force,
      partners: review.partners.map(p => ({ partner: p.name, commitment: p.commitment, called: p.called, funded: p.funded, shared: !!p.investorId })),
      flags,
    },
  }
}

export async function executePublishLpStatementsElsewhere(): Promise<Record<string, unknown>> {
  throw new Error(CONFIRM_IN_APP_MESSAGE)
}
