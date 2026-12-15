import { describe, it, expect } from 'vitest'
import { runsOnAssistant, onAssistant, RUNNER_INPUT } from './assistant-run'
import { DILIGENCE_TOOL_MANIFEST } from '@/lib/agent/diligence-tools-manifest'
import { SERVER_AI_TOOL_MANIFEST } from '@/lib/agent/server-ai-tools-manifest'
import { MEMO_TOOL_MANIFEST } from '@/lib/agent/memo-tools-manifest'
import { LETTER_TOOL_MANIFEST } from '@/lib/agent/letter-tools-manifest'
import { RECEIPT_TOOL_MANIFEST } from '@/lib/agent/receipt-tools-manifest'
import { PORTFOLIO_TOOL_MANIFEST } from '@/lib/agent/portfolio-tools-manifest'

describe('runsOnAssistant', () => {
  it('is true only for runner "assistant"', () => {
    expect(runsOnAssistant({ runner: 'assistant' })).toBe(true)
    expect(runsOnAssistant({ runner: 'server' })).toBe(false)
    expect(runsOnAssistant({})).toBe(false)
    expect(runsOnAssistant(null)).toBe(false)
    expect(runsOnAssistant('assistant')).toBe(false)
  })
})

describe('onAssistant', () => {
  it('says it wrote nothing and what to do next', () => {
    expect(onAssistant('do it', { deal: 'Acme' })).toEqual({ ran_on: 'assistant', written: false, deal: 'Acme', next: 'do it' })
  })
})

describe('tools that call the fund model offer the runner option', () => {
  const all = [
    ...DILIGENCE_TOOL_MANIFEST, ...SERVER_AI_TOOL_MANIFEST, ...MEMO_TOOL_MANIFEST,
    ...LETTER_TOOL_MANIFEST, ...RECEIPT_TOOL_MANIFEST, ...PORTFOLIO_TOOL_MANIFEST,
  ]
  for (const name of [
    'diligence_ask', 'company_generate_summary', 'portfolio_import_preview', 'diligence_memo_voice_learn',
    'lp_draft_letter', 'lp_letter_verify', 'add_receipt', 'submit_company_update',
  ]) {
    it(name, () => {
      const tool = all.find(t => t.name === name)
      expect(tool, name).toBeDefined()
      expect((tool!.inputSchema as any).properties.runner).toBe(RUNNER_INPUT)
    })
  }
})
