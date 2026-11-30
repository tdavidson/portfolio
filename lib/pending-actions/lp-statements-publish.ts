// The real approval of a staged publish_lp_statements (lp-statements.ts). Imported only by routes
// that ship Chromium (lib/pdf-routes.mjs): rendering each statement launches it.

import type { ActionDeps } from './types'
import { resolveVehicle } from '@/lib/accounting/vehicle-resolver'
import { reviewStatementPublish } from '@/lib/accounting/lp-statement-publish-review'
import { publishLpStatements } from '@/lib/accounting/lp-statement-publish'
import { unwrap } from '@/lib/service-outcome'
import { STALE_STATEMENT_PREVIEW_MESSAGE, statementRequestOf, type PublishLpStatementsInput } from './lp-statements'

export async function executePublishLpStatements(deps: ActionDeps, input: PublishLpStatementsInput): Promise<Record<string, unknown>> {
  const group = await resolveVehicle(deps.admin, deps.fundId, input.vehicle, { access: deps.access })
  // Re-read now: the period, basis, partners and figures must be what the approver was shown.
  const review = unwrap(await reviewStatementPublish(deps.admin, { fundId: deps.fundId, group }, statementRequestOf(input)))
  if (input.previewToken !== review.previewToken) throw new Error(STALE_STATEMENT_PREVIEW_MESSAGE)
  const blockers = review.flags.filter(f => f.severity === 'blocker')
  if (blockers.length) throw new Error(blockers.map(f => f.message).join(' '))

  const out = unwrap(await publishLpStatements(deps.admin, { fundId: deps.fundId, group, userId: deps.userId }, {
    period: review.period, basis: review.basis, lpEntityIds: review.partners.map(p => p.lpEntityId), force: review.force,
  }))
  return { period: out.period.label, basis: out.basis, published: out.count, documents: out.published, errors: out.errors }
}
