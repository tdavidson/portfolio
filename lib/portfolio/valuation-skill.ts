// The portfolio-company-valuation skill, as the app holds it: one source for the valuation_skill
// tool (any assistant connected over MCP) and the in-app Analyst, so both value a holding the same
// way. The skill is written first, as a generic skill in the playbook repository, and copied into
// plugin/skills/portfolio-company-valuation/ with one section added, "In Hemrock Portfolio", which
// names this app's tools. Keep the rest the same as the playbook copy. It reaches the server bundled as strings
// (lib/plugin/plugin-files.generated.ts, `npm run mcp:app`), as lp-quarterly-letter does.
//
// Pure: no server imports.

import { PLUGIN_FILES } from '@/lib/plugin/plugin-files.generated'

const DIR = 'skills/portfolio-company-valuation'

export const VALUATION_SKILL_FILES = ['SKILL.md', 'references/data-request.md', 'references/methods.md', 'references/model-layout.md', 'references/memo-template.md'] as const

function file(name: string): string {
  const text = PLUGIN_FILES[`${DIR}/${name}`]
  if (typeof text !== 'string') throw new Error(`The portfolio-company-valuation skill is missing ${name}. Run npm run mcp:app.`)
  return text
}

export function valuationSkillFiles(): Record<string, string> {
  return Object.fromEntries(VALUATION_SKILL_FILES.map(f => [f, file(f)]))
}

/** The skill's version, from its frontmatter (`metadata.version`). Stored on each valuation prepared with it. */
export function valuationSkillVersion(): string {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(file('SKILL.md'))?.[1] ?? ''
  return /^\s+version:\s*"?([^"\n]+)"?\s*$/m.exec(front)?.[1]?.trim() ?? 'unversioned'
}

/** The skill's "In Hemrock Portfolio" section: how it runs with this app's tools, beside the generic workflow. */
export function inAppWorkflow(): string {
  const md = file('SKILL.md')
  const at = md.indexOf('## In Hemrock Portfolio')
  if (at < 0) throw new Error('The portfolio-company-valuation skill has no "In Hemrock Portfolio" section.')
  return md.slice(at).trim()
}
