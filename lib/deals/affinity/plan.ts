// What a screened deal would write to the fund's Affinity: the plan a team member approves.
//
// Built from the screen and the fund's write-back settings, so everything fund-specific (the list,
// which screen output goes to which field, the status a new entry gets) is data, not code. The
// skill decides the values: its screen's `affinity` object holds them (for example a pass reason),
// and `note_html` or `note` there replaces the default note.
//
// Pure: no server imports.

export interface WriteSettings {
  enabled: boolean
  autoPost: boolean
  createEntries: boolean
  listId: number | null
  writeNote: boolean
  /** Screen output key → Affinity field id. */
  fieldMap: Record<string, number>
  statusFieldId: number | null
  /** "email", "form", "manual", "intake:<source id>" or "default" → status option (text or id). */
  statusBySource: Record<string, string>
  ownerFieldId: number | null
  writerUserId: string | null
}

export const DEFAULT_WRITE_SETTINGS: WriteSettings = {
  enabled: false, autoPost: false, createEntries: false, listId: null, writeNote: true,
  fieldMap: {}, statusFieldId: null, statusBySource: {}, ownerFieldId: null, writerUserId: null,
}

const posInt = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v.replace(/^field-/, '')) : typeof v === 'number' ? v : NaN
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Settings from a row or an admin's input, with field ids accepted as numbers, strings or `field-123`. */
export function cleanWriteSettings(raw: any): WriteSettings {
  const fieldMap: Record<string, number> = {}
  if (raw?.field_map && typeof raw.field_map === 'object' && !Array.isArray(raw.field_map)) {
    for (const [k, v] of Object.entries(raw.field_map).slice(0, 30)) {
      const id = posInt(v)
      const key = k.trim().slice(0, 80)
      if (id && key) fieldMap[key] = id
    }
  }
  const statusBySource: Record<string, string> = {}
  if (raw?.status_by_source && typeof raw.status_by_source === 'object' && !Array.isArray(raw.status_by_source)) {
    for (const [k, v] of Object.entries(raw.status_by_source).slice(0, 50)) {
      if ((typeof v === 'string' && v.trim()) || typeof v === 'number') statusBySource[k.trim().slice(0, 80)] = String(v).trim().slice(0, 200)
    }
  }
  const statusFieldId = posInt(raw?.status_field_id)
  const ownerFieldId = posInt(raw?.owner_field_id)
  // The status and owner fields are only set on entries the app creates, never through the map.
  for (const [k, id] of Object.entries(fieldMap)) if (id === statusFieldId || id === ownerFieldId) delete fieldMap[k]
  return {
    enabled: !!raw?.enabled,
    autoPost: !!raw?.auto_post,
    createEntries: !!raw?.create_entries,
    listId: posInt(raw?.list_id),
    writeNote: raw?.write_note === undefined ? true : !!raw.write_note,
    fieldMap, statusFieldId, statusBySource, ownerFieldId,
    writerUserId: typeof raw?.writer_user_id === 'string' && raw.writer_user_id ? raw.writer_user_id : null,
  }
}

export function settingsRow(s: WriteSettings): Record<string, unknown> {
  return {
    enabled: s.enabled, auto_post: s.autoPost, create_entries: s.createEntries, list_id: s.listId, write_note: s.writeNote,
    field_map: s.fieldMap, status_field_id: s.statusFieldId, status_by_source: s.statusBySource,
    owner_field_id: s.ownerFieldId, writer_user_id: s.writerUserId,
  }
}

export interface WritePlan {
  company: { name: string; domain: string | null }
  listId: number
  note: { html: string } | null
  /** Field values to add; a value already on the entry is left as it is. */
  fields: Array<{ key: string; fieldId: number; value: string | number }>
  /** Create the company and entry if they are not in Affinity; otherwise skip. */
  createEntry: boolean
  /** Set only on an entry the app creates. */
  status: { fieldId: number; value: string } | null
  owner: { fieldId: number; userId: string } | null
  ownerUserId: string | null
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const VERDICT: Record<string, string> = { advance: 'Advance', maybe: 'Discuss', pass: 'Pass' }

/** Only simple formatting tags survive in a note the skill wrote. */
export function sanitizeNoteHtml(html: string): string {
  return html
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<(?!\/?(p|ul|ol|li|strong|b|em|i|br|h[1-6])\b)[^>]*>/gi, '')
    .replace(/\s(on\w+|style|href|src)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .slice(0, 50_000)
}

export function noteHtml(screen: { verdict: string; summary: string | null; fields: Record<string, unknown>; affinity: Record<string, unknown> | null }, date: string): string {
  const a = screen.affinity ?? {}
  if (typeof a.note_html === 'string' && a.note_html.trim()) return sanitizeNoteHtml(a.note_html)
  if (typeof a.note === 'string' && a.note.trim()) return a.note.split(/\n{2,}/).map(p => `<p>${esc(p.trim()).replace(/\n/g, '<br>')}</p>`).join('')
  const lines = Object.entries(screen.fields ?? {})
    .filter(([, v]) => v != null && v !== '')
    .slice(0, 20)
    .map(([k, v]) => `<li>${esc(k.replace(/[_-]+/g, ' '))}: ${esc(String(v))}</li>`)
  return [
    `<p><strong>Screen – ${esc(date)}: ${esc(VERDICT[screen.verdict] ?? screen.verdict)}</strong></p>`,
    screen.summary ? `<p>${esc(screen.summary)}</p>` : '',
    lines.length ? `<ul>${lines.join('')}</ul>` : '',
  ].join('')
}

/** The plan for one screened deal, or why there is none. */
export function buildWritePlan(input: {
  settings: WriteSettings
  deal: { company_name: string | null; company_domain: string | null; company_url: string | null; owner_user_id: string | null }
  screen: { verdict: string; summary: string | null; fields: Record<string, unknown>; affinity: Record<string, unknown> | null }
  sourceKey: string
  date: string
}): { ok: true; plan: WritePlan } | { ok: false; reason: string } {
  const { settings: s, deal, screen } = input
  if (!s.enabled) return { ok: false, reason: 'Affinity write-back is off.' }
  if (!s.listId) return { ok: false, reason: 'No Affinity list is set for write-back.' }
  const name = (deal.company_name ?? '').trim()
  if (!name) return { ok: false, reason: 'The deal has no company name.' }
  const domain = (deal.company_domain || domainOf(deal.company_url) || '').toLowerCase() || null

  const fields: WritePlan['fields'] = []
  const a = screen.affinity ?? {}
  for (const [key, fieldId] of Object.entries(s.fieldMap)) {
    const raw = a[key]
    const values = Array.isArray(raw) ? raw : [raw]
    for (const v of values) {
      if (typeof v === 'string' && v.trim()) fields.push({ key, fieldId, value: v.trim().slice(0, 2000) })
      else if (typeof v === 'number' && Number.isFinite(v)) fields.push({ key, fieldId, value: v })
    }
  }
  const statusValue = s.statusBySource[input.sourceKey] ?? s.statusBySource.default ?? null
  const note = s.writeNote ? { html: noteHtml(screen, input.date) } : null
  if (!note && fields.length === 0 && !s.createEntries) return { ok: false, reason: 'Nothing to write: no note, and the screen gave no mapped values.' }
  return {
    ok: true,
    plan: {
      company: { name: name.slice(0, 300), domain },
      listId: s.listId,
      note,
      fields,
      createEntry: s.createEntries,
      status: s.createEntries && s.statusFieldId && statusValue ? { fieldId: s.statusFieldId, value: statusValue } : null,
      owner: s.createEntries && s.ownerFieldId && deal.owner_user_id ? { fieldId: s.ownerFieldId, userId: deal.owner_user_id } : null,
      ownerUserId: deal.owner_user_id,
    },
  }
}

export function domainOf(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`)
    return u.hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

/**
 * The value to send for a field: a dropdown option's id for ranked dropdowns, its text for plain
 * dropdowns, matched to the option by text or id (case ignored). Null when the field has options
 * and none matches.
 */
export function resolveFieldValue(field: { value_type: number; dropdown_options?: Array<{ id: number; text: string }> }, value: string | number): string | number | null {
  const opts = field.dropdown_options ?? []
  if (opts.length === 0) return field.value_type === 3 ? (Number.isFinite(Number(value)) ? Number(value) : null) : value
  const v = String(value).trim().toLowerCase()
  const opt = opts.find(o => String(o.id) === v || o.text.trim().toLowerCase() === v)
  if (!opt) return null
  return field.value_type === 7 ? opt.id : opt.text
}
