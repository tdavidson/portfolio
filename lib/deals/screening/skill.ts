// A fund's deal-screening skill, and the contract every screen returns, whoever runs it.
//
// The skill is the fund's own (uploaded in Settings → Deal screening, stored in its database, never in
// this repository). The app adds one thing to it: the output contract below, so a screen run by the
// app's worker, by `deals_screen` over MCP, or by an assistant that ran the skill itself and saved it
// with `deals_save_screen`, all land in the same shape on the deal.
//
// Pure: no server imports.

export const SCREEN_VERDICTS = ['advance', 'maybe', 'pass'] as const
export type ScreenVerdict = typeof SCREEN_VERDICTS[number]

export const FIT_SCORES = ['strong', 'moderate', 'weak', 'out_of_thesis', 'spam'] as const
export type FitScore = typeof FIT_SCORES[number]

export const SCREEN_DOORS = ['automatic', 'app', 'mcp', 'assistant'] as const
export type ScreenDoor = typeof SCREEN_DOORS[number]

export interface SkillFile { path: string; content: string }

export interface SkillBundle {
  name: string
  description: string | null
  skillMd: string
  files: SkillFile[]
}

export interface ScreenResult {
  verdict: ScreenVerdict
  fitScore: FitScore | null
  summary: string
  reportMd: string
  fields: Record<string, string | number | boolean | null>
  affinity: Record<string, unknown> | null
}

export const MAX_SKILL_MD = 200_000
export const MAX_SKILL_FILES = 40
export const MAX_SKILL_TOTAL = 1_000_000

/** Text files a skill may carry. Scripts are kept (they run only through the Skills API runner). */
const TEXT_EXT = /\.(md|markdown|txt|json|ya?ml|csv|tsv|py|js|mjs|ts|sh|sql|html|xml|toml|ini)$/i
const SCRIPT_EXT = /\.(py|js|mjs|ts|sh)$/i

/** The frontmatter of a SKILL.md, with the `name` and `description` a skill must have. */
export function parseFrontmatter(md: string): { name: string | null; description: string | null; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md)
  if (!m) return { name: null, description: null, body: md.trim() }
  const front = m[1]
  const field = (key: string) => {
    const line = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(front)?.[1]?.trim() ?? ''
    const v = line.replace(/^["']|["']$/g, '').trim()
    return v && v !== '>' && v !== '|' ? v : null
  }
  return { name: field('name'), description: field('description'), body: md.slice(m[0].length).trim() }
}

/**
 * Check and normalise an uploaded skill: SKILL.md text plus any other text files. Paths are made
 * relative to the skill's folder (a zip usually holds one top folder), and anything that is not a
 * text file, or would climb out of the folder, is refused rather than kept silently.
 */
export function normaliseSkillBundle(input: { skillMd: string; files?: SkillFile[] }): { ok: true; bundle: SkillBundle } | { ok: false; error: string } {
  const skillMd = String(input.skillMd ?? '').replace(/\r\n/g, '\n').trim()
  if (!skillMd) return { ok: false, error: 'The skill needs a SKILL.md.' }
  if (skillMd.length > MAX_SKILL_MD) return { ok: false, error: `SKILL.md is over ${MAX_SKILL_MD.toLocaleString()} characters.` }
  const { name, description, body } = parseFrontmatter(skillMd)
  if (!body) return { ok: false, error: 'SKILL.md has no instructions after its frontmatter.' }

  const files: SkillFile[] = []
  let total = skillMd.length
  for (const f of input.files ?? []) {
    const path = String(f?.path ?? '').replace(/\\/g, '/').replace(/^\.?\/+/, '')
    if (!path || /(^|\/)SKILL\.md$/i.test(path)) continue
    if (path.split('/').some(p => p === '..' || p === '')) return { ok: false, error: `"${path}" is not a path inside the skill.` }
    if (/(^|\/)(__MACOSX|\.DS_Store)/.test(path)) continue
    if (!TEXT_EXT.test(path)) return { ok: false, error: `"${path}" is not a text file. A skill can carry Markdown, text, data and script files.` }
    const content = String(f?.content ?? '')
    total += content.length
    files.push({ path, content })
  }
  if (files.length > MAX_SKILL_FILES) return { ok: false, error: `A skill can have at most ${MAX_SKILL_FILES} files besides SKILL.md.` }
  if (total > MAX_SKILL_TOTAL) return { ok: false, error: 'The skill is over 1 MB of text.' }

  return {
    ok: true,
    bundle: { name: (name ?? 'deal-screening').slice(0, 64), description: description?.slice(0, 1024) ?? null, skillMd, files },
  }
}

/** A skill whose scripts need code execution to run as written. */
export function skillHasScripts(files: SkillFile[]): boolean {
  return files.some(f => SCRIPT_EXT.test(f.path))
}

/** Strip a shared top folder from zip entry paths (`my-skill/SKILL.md` → `SKILL.md`). */
export function stripTopFolder(entries: SkillFile[]): { skillMd: string | null; files: SkillFile[] } {
  const skill = entries
    .filter(e => /(^|\/)SKILL\.md$/i.test(e.path) && !/__MACOSX/.test(e.path))
    .sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0]
  if (!skill) return { skillMd: null, files: [] }
  const prefix = skill.path.slice(0, skill.path.length - 'SKILL.md'.length)
  const files = entries
    .filter(e => e !== skill && e.path.startsWith(prefix))
    .map(e => ({ path: e.path.slice(prefix.length), content: e.content }))
  return { skillMd: skill.content, files }
}

/**
 * What the app needs back from every screen, appended to the fund's skill. The skill decides how to
 * judge a deal and what the report says; this only fixes the envelope.
 */
export const OUTPUT_CONTRACT = `## Output for the app

After you have screened the deal by the skill above, return ONE JSON object and nothing else:

{
  "verdict": "advance" | "maybe" | "pass",
  "fit_score": "strong" | "moderate" | "weak" | "out_of_thesis" | "spam",
  "summary": "<two or three sentences a partner can read cold: the call and the reason>",
  "report_markdown": "<the full screen as the skill above lays it out, in Markdown>",
  "fields": { "<field the skill defines>": "<value>" },
  "affinity": { "<CRM field>": "<value>" } | null
}

- verdict: advance = take a first meeting; maybe = needs more before deciding; pass = no.
- fit_score maps the call onto the fund's usual scale. Use "spam" only for messages that are not a pitch.
- fields: any scores, ratings or tags the skill produces, as flat key/value pairs. {} if none.
- affinity: only if the skill says what to record in the fund's CRM; the values it would write. Otherwise null. Do not write to any CRM yourself.
- If a fact is not in the materials, say so in the report rather than guessing.`

/** The system prompt for the text runner: the skill's instructions, its reference files, the contract. */
export function screeningSystemPrompt(bundle: Pick<SkillBundle, 'skillMd' | 'files'>, thesis: string | null): string {
  const { body } = parseFrontmatter(bundle.skillMd)
  const refs = bundle.files
    .filter(f => !SCRIPT_EXT.test(f.path))
    .map(f => `<file path="${f.path.replace(/"/g, '')}">\n${f.content}\n</file>`)
    .join('\n\n')
  return [
    'You are screening an inbound pitch for a venture fund, following the fund\'s own screening skill below exactly.',
    thesis?.trim() ? `--- FUND THESIS ---\n${thesis.trim()}` : '',
    `--- SCREENING SKILL ---\n${body}`,
    refs ? `--- SKILL FILES ---\n${refs}` : '',
    OUTPUT_CONTRACT,
  ].filter(Boolean).join('\n\n')
}

/** Read a screen out of a model's answer (or an assistant's tool input), refusing anything off-contract. */
export function parseScreenResult(raw: unknown): { ok: true; result: ScreenResult } | { ok: false; error: string } {
  let obj: any = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1]
    const candidate = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)
    try { obj = JSON.parse(candidate) } catch { return { ok: false, error: 'The screen did not come back as JSON.' } }
  }
  if (!obj || typeof obj !== 'object') return { ok: false, error: 'The screen is empty.' }
  const verdict = String(obj.verdict ?? '').trim().toLowerCase()
  if (!(SCREEN_VERDICTS as readonly string[]).includes(verdict)) {
    return { ok: false, error: 'verdict must be advance, maybe or pass.' }
  }
  const fitRaw = obj.fit_score == null ? null : String(obj.fit_score).trim().toLowerCase()
  if (fitRaw && !(FIT_SCORES as readonly string[]).includes(fitRaw)) {
    return { ok: false, error: 'fit_score must be strong, moderate, weak, out_of_thesis or spam.' }
  }
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : ''
  const reportMd = typeof obj.report_markdown === 'string' ? obj.report_markdown.trim()
    : typeof obj.report === 'string' ? obj.report.trim() : ''
  if (!summary && !reportMd) return { ok: false, error: 'The screen needs a summary or a report.' }

  const fields: ScreenResult['fields'] = {}
  if (obj.fields && typeof obj.fields === 'object' && !Array.isArray(obj.fields)) {
    for (const [k, v] of Object.entries(obj.fields).slice(0, 50)) {
      const key = k.trim().slice(0, 80)
      if (!key) continue
      fields[key] = v == null || typeof v === 'number' || typeof v === 'boolean' ? (v as any) : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 2000)
    }
  }
  const affinity = obj.affinity && typeof obj.affinity === 'object' && !Array.isArray(obj.affinity) ? obj.affinity as Record<string, unknown> : null

  return {
    ok: true,
    result: {
      verdict: verdict as ScreenVerdict,
      fitScore: (fitRaw as FitScore | null) ?? defaultFit(verdict as ScreenVerdict),
      summary: summary.slice(0, 4000),
      reportMd: reportMd.slice(0, 100_000),
      fields,
      affinity,
    },
  }
}

/** A verdict with no fit score still files under the usual scale. */
function defaultFit(v: ScreenVerdict): FitScore {
  return v === 'advance' ? 'strong' : v === 'maybe' ? 'moderate' : 'weak'
}
