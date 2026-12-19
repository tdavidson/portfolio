// Reading a deal out of whatever JSON an intake webhook source posts.
//
// Each source has a field map: for each deal field, the key or path of the payload field that holds
// it (`company.name`, `answers[0].value`, or a form question's full wording). A field with no path set
// is looked for under a few common names, then by the words of the keys, so a form's questions
// ("What is your company's name?") are found without a map. Everything in the payload, mapped or
// not, becomes the source's report on the deal, so an analysis the source sent is read by the
// screen, except the keys the source leaves out (`exclude`), which are dropped before anything is
// stored: a form's questions the fund does not want kept or screened on.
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

/**
 * Read a key or a path from a value. A key the object has, as written or ignoring case, spaces and
 * punctuation, wins: form questions hold dots and brackets. Otherwise `a.b[0].c` (or `a.b.0.c`).
 */
export function getPath(obj: unknown, path: string): unknown {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    const o = obj as Record<string, unknown>
    if (Object.prototype.hasOwnProperty.call(o, path)) return o[path]
    const key = findKey(o, path)
    if (key !== undefined) return o[key]
  }
  const steps = path.trim().replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  let cur: any = obj
  for (const step of steps) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[step]
  }
  return cur
}

const norm = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The object's key that matches, ignoring case, spaces and punctuation. */
function findKey(o: Record<string, unknown>, wanted: string): string | undefined {
  const w = norm(wanted)
  if (!w) return undefined
  return Object.keys(o).find(k => norm(k) === w)
}

const words = (k: string) => k.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)

/**
 * Whether a key reads like a question asking for the field, by its words: "What is your company's
 * name?", "Please share your company website.", "Briefly describe what you do". Order matters only
 * between fields; the first key that fits a field is used.
 */
function keyAsks(key: string, field: IntakeField): boolean {
  const w = words(key)
  const has = (...xs: string[]) => xs.some(x => w.includes(x))
  const starts = (...xs: string[]) => xs.some(x => w.some(y => y.startsWith(x)))
  const aboutReferral = starts('refer', 'introduc', 'intro')
  switch (field) {
    case 'company_url':
      return has('website', 'url', 'domain', 'site') && !has('linkedin', 'twitter', 'deck')
    case 'company_name':
      return has('company', 'startup', 'business', 'organization', 'venture') && has('name', 'called')
    case 'founder_email':
      return (has('email') || (has('e') && has('mail'))) && !aboutReferral && !has('partner', 'owner', 'team')
    case 'founder_name':
      return has('name') && !has('company', 'startup', 'business', 'organization', 'venture') && !aboutReferral
        && (has('your', 'founder', 'full', 'first', 'last', 'contact', 'ceo'))
    case 'pitch':
      return starts('descri', 'pitch', 'summar', 'overview') || (has('what') && has('does', 'do') && has('company', 'startup', 'business'))
    case 'referrer_name':
      return aboutReferral && !has('email')
    case 'referrer_email':
      return aboutReferral && has('email')
    default:
      return false
  }
}

function present(v: unknown): boolean {
  return v != null && v !== '' && !(Array.isArray(v) && v.length === 0)
}

/** The top-level key a field would be read from when the map leaves it unset, if any. */
export function guessKey(keys: string[], field: IntakeField): string | undefined {
  const wanted = COMMON_NAMES[field].map(norm)
  for (const w of wanted) {
    const k = keys.find(x => norm(x) === w)
    if (k !== undefined) return k
  }
  if (field === 'owner_email' || field === 'external_id') return undefined
  return keys.find(k => keyAsks(k, field))
}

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
  const asked = guessKey(Object.keys(payload).filter(k => present(payload[k])), field)
  if (asked !== undefined) return payload[asked]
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

/** The keys a source leaves out, as stored with its field map (`_exclude`). */
export function excludedKeys(fieldMap: unknown): string[] {
  const raw = (fieldMap as any)?._exclude
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.filter((k: unknown): k is string => typeof k === 'string' && !!k.trim()).map(k => k.trim().slice(0, 500)))].slice(0, 200)
}

/** The payload without the keys the source leaves out (top level, as written or ignoring case and punctuation). */
export function stripExcluded(payload: Record<string, unknown>, exclude: string[]): Record<string, unknown> {
  if (exclude.length === 0) return payload
  const drop = new Set(exclude.map(norm))
  return Object.fromEntries(Object.entries(payload).filter(([k]) => !drop.has(norm(k))))
}

/** A source's field map as stored: the paths, plus the keys it leaves out. */
export function fieldMapRow(fieldMap: unknown, exclude: unknown): Record<string, unknown> {
  const keys = excludedKeys({ _exclude: exclude })
  return keys.length ? { ...cleanFieldMap(fieldMap), _exclude: keys } : { ...cleanFieldMap(fieldMap) }
}

/** The payload's top-level keys, to pick fields from in Settings. */
export function payloadKeys(payload: Record<string, unknown>): string[] {
  return Object.keys(payload).slice(0, 200).map(k => k.slice(0, 500))
}

/** Keep only known fields with a non-empty path. */
export function cleanFieldMap(input: unknown): FieldMap {
  const out: FieldMap = {}
  if (!input || typeof input !== 'object') return out
  for (const f of INTAKE_FIELDS) {
    const v = (input as Record<string, unknown>)[f]
    if (typeof v === 'string' && v.trim()) out[f] = v.trim().slice(0, 500)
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
