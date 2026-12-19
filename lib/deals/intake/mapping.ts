// Reading a deal out of whatever JSON an intake webhook source posts.
//
// Each source has a field map: for each deal field, the path of the payload field that holds it
// (`company.name`, `answers[0].value`, `Company`). A field with no path set is looked for under a few
// common names, so a simple payload needs no map at all. Everything in the payload, mapped or not,
// becomes the source's report on the deal, so an analysis the source sent is read by the screen.
//
// Pure: no server imports.

export const INTAKE_FIELDS = [
  'company_name', 'company_url', 'founder_name', 'founder_email', 'pitch',
  'referrer_name', 'referrer_email', 'owner_email', 'external_id',
] as const
export type IntakeField = typeof INTAKE_FIELDS[number]
export type FieldMap = Partial<Record<IntakeField, string>>

export const INTAKE_FIELD_LABELS: Record<IntakeField, string> = {
  company_name: 'Company name',
  company_url: 'Company website',
  founder_name: 'Founder name',
  founder_email: 'Founder email',
  pitch: 'Pitch or summary',
  referrer_name: 'Referrer name',
  referrer_email: 'Referrer email',
  owner_email: 'Team member it came to (email)',
  external_id: 'Unique id (to ignore repeats)',
}

/** Where each field is looked for when the map leaves it unset (case and punctuation ignored). */
const COMMON_NAMES: Record<IntakeField, string[]> = {
  company_name: ['company_name', 'company', 'companyname', 'startup', 'startup_name', 'organization', 'organization_name', 'name'],
  company_url: ['company_url', 'website', 'url', 'company_website', 'domain', 'site'],
  founder_name: ['founder_name', 'founder', 'founders', 'contact_name', 'ceo', 'submitter_name'],
  founder_email: ['founder_email', 'email', 'contact_email', 'submitter_email'],
  pitch: ['pitch', 'summary', 'description', 'one_liner', 'overview', 'about', 'company_description'],
  referrer_name: ['referrer_name', 'referrer', 'referred_by', 'introduced_by'],
  referrer_email: ['referrer_email', 'referred_by_email'],
  owner_email: ['owner_email', 'partner_email', 'assigned_to', 'owner'],
  external_id: ['external_id', 'id', 'report_id', 'submission_id', 'response_id', 'uuid'],
}

export const MAX_INTAKE_BYTES = 1_000_000
const MAX_REPORT_CHARS = 200_000

/** Read `a.b[0].c` (or `a.b.0.c`) from a value; undefined if any step is missing. */
export function getPath(obj: unknown, path: string): unknown {
  const steps = path.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let cur: any = obj
  for (const step of steps) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[step]
  }
  return cur
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '')

/** A top-level (or one level down) key whose name matches one of the common names. */
function findCommon(payload: Record<string, unknown>, field: IntakeField): unknown {
  const wanted = COMMON_NAMES[field].map(norm)
  const scan = (o: Record<string, unknown>) => {
    for (const w of wanted) {
      const key = Object.keys(o).find(k => norm(k) === w)
      if (key !== undefined && o[key] != null && o[key] !== '') return o[key]
    }
    return undefined
  }
  const top = scan(payload)
  if (top !== undefined) return top
  for (const v of Object.values(payload)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = scan(v as Record<string, unknown>)
      if (inner !== undefined) return inner
    }
  }
  return undefined
}

function asText(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return v.map(asText).filter(Boolean).join(', ')
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.name === 'string') return o.name.trim()
    return JSON.stringify(v)
  }
  return ''
}

export type MappedDeal = Record<IntakeField, string>

/** The deal fields from a payload, by the source's map, then by common names. */
export function mapPayload(payload: Record<string, unknown>, map: FieldMap): MappedDeal {
  const out = {} as MappedDeal
  for (const f of INTAKE_FIELDS) {
    const path = map[f]?.trim()
    const raw = path ? getPath(payload, path) : findCommon(payload, f)
    out[f] = asText(raw).slice(0, f === 'pitch' ? 20_000 : 500)
  }
  return out
}

/** Keep only known fields with a non-empty path. */
export function cleanFieldMap(input: unknown): FieldMap {
  const out: FieldMap = {}
  if (!input || typeof input !== 'object') return out
  for (const f of INTAKE_FIELDS) {
    const v = (input as Record<string, unknown>)[f]
    if (typeof v === 'string' && v.trim()) out[f] = v.trim().slice(0, 200)
  }
  return out
}

function label(key: string): string {
  return key.replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^\w/, c => c.toUpperCase())
}

/** The whole payload as readable Markdown: nested keys become headings, lists become bullets. */
export function payloadToMarkdown(payload: unknown, title: string): string {
  const lines: string[] = [`# ${title}`, '']
  const walk = (v: unknown, depth: number, key?: string) => {
    const h = '#'.repeat(Math.min(depth + 1, 6))
    if (v == null || v === '') return
    if (Array.isArray(v)) {
      if (key) lines.push(`${h} ${label(key)}`, '')
      if (v.every(x => x == null || typeof x !== 'object')) {
        for (const x of v) if (x != null && x !== '') lines.push(`- ${String(x)}`)
        lines.push('')
      } else {
        v.forEach((x, i) => walk(x, depth + 1, `${key ? label(key) : 'Item'} ${i + 1}`))
      }
      return
    }
    if (typeof v === 'object') {
      if (key) lines.push(`${h} ${label(key)}`, '')
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, depth + 1, k)
      return
    }
    const text = String(v)
    if (text.length > 120 || text.includes('\n')) lines.push(`${h} ${label(key ?? 'Value')}`, '', text, '')
    else lines.push(`**${label(key ?? 'Value')}:** ${text}`, '')
  }
  walk(payload, 1)
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').slice(0, MAX_REPORT_CHARS)
}

/**
 * The body of a post: JSON, or a form post (`application/x-www-form-urlencoded`) as flat fields.
 * A JSON array of one object is taken as that object.
 */
export function parseIntakeBody(raw: string, contentType: string): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  if (raw.length > MAX_INTAKE_BYTES) return { ok: false, error: 'The payload is too large (1 MB at most).' }
  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    const params = new URLSearchParams(raw)
    const payload: Record<string, unknown> = {}
    for (const [k, v] of params) payload[k] = v
    return { ok: true, payload }
  }
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return { ok: false, error: 'The body must be JSON (or a form post).' } }
  if (Array.isArray(parsed) && parsed.length === 1) parsed = parsed[0]
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'The JSON must be an object.' }
  return { ok: true, payload: parsed as Record<string, unknown> }
}
