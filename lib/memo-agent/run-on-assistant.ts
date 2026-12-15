/**
 * A memo-agent job can run on the person's own assistant even when the fund has a server AI key:
 * the chat tool asks for it per run, and the job carries `payload.runner = 'assistant'`. Without a
 * key every model job runs on the assistant anyway (worker.ts hands it over).
 *
 * The follow-up jobs a stage enqueues (continuations, synthesis, checklist, review) carry the same
 * marker, so one run stays on the assistant from start to finish.
 */
export const RUNNER_ASSISTANT = 'assistant'

type WithPayload = { payload?: Record<string, unknown> | null }

/** Whether this job was asked to run on the person's assistant. */
export function requestedAssistant(job: WithPayload): boolean {
  return job.payload?.runner === RUNNER_ASSISTANT
}

/** A follow-up job's payload, marked for the assistant when its parent was. */
export function followUpPayload(parent: WithPayload, payload: Record<string, unknown>): Record<string, unknown> {
  return requestedAssistant(parent) ? { ...payload, runner: RUNNER_ASSISTANT } : payload
}
