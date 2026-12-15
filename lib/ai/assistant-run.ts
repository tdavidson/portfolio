// Running one call on the person's own assistant even when the fund has a server key.
//
// Tools that call the fund's model take `runner: "assistant"`. The key stays the default; the
// option is asked for per call (decided by the fund owner). With it the tool spends nothing on the
// fund's key and returns what the assistant needs to do the work itself, with the tools to finish.

export const RUNNER_ASSISTANT = 'assistant' as const

/** Input schema property shared by every tool that offers the option. */
export const RUNNER_INPUT = {
  type: 'string',
  enum: ['server', RUNNER_ASSISTANT],
  description:
    'Who does the AI work. "server" (default) uses the fund\'s own model when it has a key. "assistant" spends nothing on ' +
    'the fund\'s key: the tool returns what you need and you do the work yourself. Use "assistant" only when the person asks for it.',
} as const

/** Whether this call asked to run on the person's assistant. */
export function runsOnAssistant(input: unknown): boolean {
  return !!input && typeof input === 'object' && (input as { runner?: unknown }).runner === RUNNER_ASSISTANT
}

/** The answer a tool gives instead of calling the fund's model. */
export function onAssistant(next: string, extra: Record<string, unknown> = {}) {
  return { ran_on: RUNNER_ASSISTANT, written: false, ...extra, next }
}
