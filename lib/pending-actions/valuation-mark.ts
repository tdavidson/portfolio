// The staged mark from a quarterly valuation (lib/portfolio/valuations.ts): the preview shows the
// approver the proposed value, the change, the range and the memo; approving posts it as a mark
// with the memo behind it. Nothing is posted when it is staged.

import type { ActionDeps, PreviewResult } from './types'
import { APPLY_VALUATION_MARK_SCHEMA } from '@/lib/agent/valuation-tools-manifest'
import { executeApplyValuationMark, previewApplyValuationMark, previewSaveValuation, saveValuation, type ApplyMarkInput } from '@/lib/portfolio/valuations'

export { APPLY_VALUATION_MARK_SCHEMA }

export function previewApplyValuation(deps: ActionDeps, input: ApplyMarkInput): Promise<PreviewResult> {
  return previewApplyValuationMark(deps, input)
}

export function executeApplyValuation(deps: ActionDeps, input: ApplyMarkInput): Promise<Record<string, unknown>> {
  return executeApplyValuationMark(deps, input)
}

/** The in-app Analyst's draft of a valuation's memo and proposal: approving it saves them and posts nothing. */
export function previewSaveValuationDraft(deps: ActionDeps, input: Record<string, unknown>): Promise<PreviewResult> {
  return previewSaveValuation(deps, input)
}

export function executeSaveValuationDraft(deps: ActionDeps, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return saveValuation(deps, input)
}
