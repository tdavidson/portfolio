// Run a screening skill that carries scripts through the Anthropic Skills API, so its scripts run in
// Anthropic's code-execution container instead of being pasted into a prompt they cannot run in.
//
// The skill is uploaded once per version to the fund's own Anthropic account (its key), and the id
// is kept on the skill row with a hash of the key, so a changed key uploads it again.

import Anthropic, { toFile } from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ContentBlock, TokenUsage } from '@/lib/ai/types'
import { keyHash, type StoredSkill } from './service'
import { OUTPUT_CONTRACT } from './skill'

const BETAS = ['code-execution-2025-08-25', 'skills-2025-10-02']
/** A skill run that pauses (long code execution) is resumed this many times at most. */
const MAX_CONTINUES = 4

/** Skill folder names allow lowercase letters, digits and hyphens. */
export function skillFolderName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
  return slug || 'deal-screening'
}

async function ensureUploaded(client: Anthropic, admin: SupabaseClient, skill: StoredSkill, apiKey: string): Promise<string> {
  const hash = keyHash(apiKey)
  if (skill.anthropicSkillId && skill.anthropicKeyHash === hash) return skill.anthropicSkillId
  const folder = skillFolderName(skill.name)
  const files = [
    await toFile(Buffer.from(skill.skillMd, 'utf8'), `${folder}/SKILL.md`),
    ...(await Promise.all(skill.files.map(f => toFile(Buffer.from(f.content, 'utf8'), `${folder}/${f.path}`)))),
  ]
  const created = await client.beta.skills.create({
    display_title: `${skill.name} v${skill.version}`,
    files,
    betas: ['skills-2025-10-02'],
  })
  await (admin as any).from('deal_screening_skills')
    .update({ anthropic_skill_id: created.id, anthropic_key_hash: hash }).eq('id', skill.id)
  return created.id
}

function toAnthropicContent(blocks: ContentBlock[]): any[] {
  return blocks.map(b => {
    if (b.type === 'text') return { type: 'text', text: b.text }
    if (b.type === 'document') return { type: 'document', source: { type: 'base64', media_type: b.mediaType, data: b.data } }
    return { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } }
  })
}

export async function runWithSkillsApi(params: {
  admin: SupabaseClient
  apiKey: string
  model: string
  skill: StoredSkill
  thesis: string | null
  content: ContentBlock[]
}): Promise<{ text: string; usage: TokenUsage }> {
  const client = new Anthropic({ apiKey: params.apiKey })
  const skillId = await ensureUploaded(client, params.admin, params.skill, params.apiKey)
  const system = [
    `Use the ${skillFolderName(params.skill.name)} skill to screen the inbound deal below.`,
    params.thesis?.trim() ? `\n## Fund thesis\n${params.thesis.trim()}` : '',
    `\n${OUTPUT_CONTRACT}`,
  ].join('\n')

  const messages: any[] = [{ role: 'user', content: toAnthropicContent(params.content) }]
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 }
  let containerId: string | undefined
  let text = ''
  for (let i = 0; i <= MAX_CONTINUES; i++) {
    const res: any = await client.beta.messages.create({
      model: params.model,
      max_tokens: 16000,
      system,
      messages,
      betas: BETAS,
      container: { ...(containerId ? { id: containerId } : {}), skills: [{ type: 'custom', skill_id: skillId, version: 'latest' }] },
      tools: [{ type: 'code_execution_20250825', name: 'code_execution' }],
    } as any)
    usage.inputTokens += res.usage?.input_tokens ?? 0
    usage.outputTokens += res.usage?.output_tokens ?? 0
    containerId = res.container?.id ?? containerId
    text = (res.content as any[]).filter(b => b.type === 'text').map(b => b.text).join('\n')
    if (res.stop_reason !== 'pause_turn') break
    messages.push({ role: 'assistant', content: res.content })
  }
  return { text, usage }
}
