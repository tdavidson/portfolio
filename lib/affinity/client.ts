/**
 * Affinity REST client (API v1).
 *
 * Why v1 and not v2: v2 is the newer surface but is not at feature parity — it
 * has no company-scoped notes listing and no file download. v1 has exactly what
 * the data-room importer needs:
 *   GET /organizations?term=            — match a diligence deal to an Affinity org
 *   GET /notes?organization_id=         — the notes themselves
 *   GET /entity-files?organization_id=  — files people attached in Affinity
 *   GET /entity-files/{id}/download     — the bytes
 *
 * Writes (the deal write-back only, lib/deals/affinity/): create an organization, a list entry, a
 * note and a field value. Nothing else in the app writes to Affinity, and the hosted Affinity MCP
 * server stays filtered to its read tools (tools.ts).
 *
 * Auth: HTTP Basic with an empty username and the API key as the password.
 * Rate limits: 900 req/min per user. We fetch sequentially and honour 429s.
 */

const BASE = 'https://api.affinity.co'

export interface AffinityOrganization {
  id: number
  name: string
  domain: string | null
  domains?: string[]
}

export interface AffinityNote {
  id: number
  creator_id: number | null
  content: string
  /** 0 = plain text, 2 = HTML, 3 = AI notetaker (HTML). */
  type: number
  organization_ids: number[]
  person_ids: number[]
  opportunity_ids: number[]
  created_at: string
  updated_at: string | null
}

export interface AffinityEntityFile {
  id: number
  name: string
  size: number
  organization_id: number | null
  person_id: number | null
  opportunity_id: number | null
  uploader_id: number | null
  created_at: string
}

export interface AffinityField {
  id: number
  name: string
  list_id: number | null
  /** 0 person, 1 organization, 2 text or dropdown, 3 number, 4 date, 5 location, 6 long text, 7 ranked dropdown. */
  value_type: number
  allows_multiple: boolean
  dropdown_options: Array<{ id: number; text: string }>
}

export interface AffinityFieldValue {
  id: number
  field_id: number
  entity_id: number
  list_entry_id: number | null
  value: unknown
}

export interface AffinityListEntry {
  id: number
  list_id: number
  entity_id: number
}

export interface AffinityPerson {
  id: number
  type: number
  first_name: string
  last_name: string
  primary_email: string | null
  emails: string[]
}

export interface AffinityWhoAmI {
  user: { id: number; firstName: string; lastName: string; emailAddress: string }
  tenant: { id: number; name: string; subdomain: string }
}

export class AffinityError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'AffinityError'
  }
}

export class AffinityClient {
  private readonly auth: string

  constructor(apiKey: string) {
    // Basic auth, empty username. Affinity documents the key as the password.
    this.auth = 'Basic ' + Buffer.from(`:${apiKey}`).toString('base64')
  }

  private async request<T>(path: string, opts: { raw?: boolean; method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
    // One retry on 429. Affinity's per-minute budget (900/user) is generous
    // relative to a data-room import, so a single backoff is plenty; a longer
    // retry chain would just stall a user-facing stream.
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetch(`${BASE}${path}`, {
        method: opts.method ?? 'GET',
        headers: {
          Authorization: this.auth,
          Accept: opts.raw ? '*/*' : 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      })

      if (res.status === 429 && attempt === 0) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '2')
        await new Promise(r => setTimeout(r, Math.min(retryAfter, 10) * 1000))
        continue
      }

      if (!res.ok) {
        const body = await res.text().catch(() => '')
        throw new AffinityError(
          affinityErrorMessage(res.status, body),
          res.status
        )
      }

      return (opts.raw ? Buffer.from(await res.arrayBuffer()) : await res.json()) as T
    }
    throw new AffinityError('Affinity rate limit exceeded — try again shortly', 429)
  }

  /** Validate a key and identify who it belongs to. Used at connect time. */
  async whoami(): Promise<AffinityWhoAmI> {
    return this.request<AffinityWhoAmI>('/auth/whoami')
  }

  /** Search organizations by name or domain. Used to link a deal to an Affinity org. */
  async searchOrganizations(term: string): Promise<AffinityOrganization[]> {
    const res = await this.request<{ organizations: AffinityOrganization[] }>(
      `/organizations?term=${encodeURIComponent(term)}&page_size=20`
    )
    return res.organizations ?? []
  }

  async getOrganization(id: number): Promise<AffinityOrganization> {
    return this.request<AffinityOrganization>(`/organizations/${id}`)
  }

  /**
   * All notes attached to an organization (or opportunity), following pagination
   * to the end. A long-lived deal can accumulate hundreds of notes, so this is
   * capped — the cap is reported to the caller rather than silently truncating.
   */
  async listNotes(
    scope: { organizationId?: number; opportunityId?: number },
    maxNotes = 500
  ): Promise<{ notes: AffinityNote[]; truncated: boolean }> {
    const notes: AffinityNote[] = []
    let pageToken: string | null = null
    let truncated = false

    do {
      const params = new URLSearchParams({ page_size: '100' })
      if (scope.organizationId) params.set('organization_id', String(scope.organizationId))
      if (scope.opportunityId) params.set('opportunity_id', String(scope.opportunityId))
      if (pageToken) params.set('page_token', pageToken)

      const res: { notes?: AffinityNote[]; next_page_token?: string | null } =
        await this.request(`/notes?${params.toString()}`)

      notes.push(...(res.notes ?? []))
      pageToken = res.next_page_token ?? null

      if (notes.length >= maxNotes) {
        truncated = pageToken !== null
        break
      }
    } while (pageToken)

    return { notes: notes.slice(0, maxNotes), truncated }
  }

  /** Files people attached to the organization inside Affinity. */
  async listEntityFiles(
    scope: { organizationId?: number; opportunityId?: number }
  ): Promise<AffinityEntityFile[]> {
    const files: AffinityEntityFile[] = []
    let pageToken: string | null = null

    do {
      const params = new URLSearchParams({ page_size: '100' })
      if (scope.organizationId) params.set('organization_id', String(scope.organizationId))
      if (scope.opportunityId) params.set('opportunity_id', String(scope.opportunityId))
      if (pageToken) params.set('page_token', pageToken)

      const res: { entity_files?: AffinityEntityFile[]; next_page_token?: string | null } =
        await this.request(`/entity-files?${params.toString()}`)

      files.push(...(res.entity_files ?? []))
      pageToken = res.next_page_token ?? null
    } while (pageToken)

    return files
  }

  async downloadEntityFile(id: number): Promise<Buffer> {
    return this.request<Buffer>(`/entity-files/${id}/download`, { raw: true })
  }

  /** An organization with the list entries it is on (only this endpoint returns them). */
  async getOrganizationWithEntries(id: number): Promise<AffinityOrganization & { list_entries?: AffinityListEntry[] }> {
    return this.request(`/organizations/${id}`)
  }

  /** People by email or name; internal team members have type 1. */
  async searchPersons(term: string): Promise<AffinityPerson[]> {
    const res = await this.request<{ persons: AffinityPerson[] }>(`/persons?term=${encodeURIComponent(term)}&page_size=10`)
    return res.persons ?? []
  }

  /** The fields of a list, with their dropdown options. */
  async listFields(listId: number): Promise<AffinityField[]> {
    return this.request<AffinityField[]>(`/fields?list_id=${listId}`)
  }

  async listFieldValues(listEntryId: number): Promise<AffinityFieldValue[]> {
    return this.request<AffinityFieldValue[]>(`/field-values?list_entry_id=${listEntryId}`)
  }

  // ── Writes (deal write-back only) ──

  async createOrganization(input: { name: string; domain?: string | null }): Promise<AffinityOrganization> {
    return this.request('/organizations', { method: 'POST', body: { name: input.name, ...(input.domain ? { domain: input.domain } : {}) } })
  }

  async createListEntry(listId: number, entityId: number): Promise<AffinityListEntry> {
    return this.request(`/lists/${listId}/list-entries`, { method: 'POST', body: { entity_id: entityId } })
  }

  /** A note on an organization; type 2 is HTML. */
  async createNote(input: { organizationIds: number[]; content: string; html?: boolean }): Promise<AffinityNote> {
    return this.request('/notes', {
      method: 'POST',
      body: { organization_ids: input.organizationIds, content: input.content, type: input.html === false ? 0 : 2 },
    })
  }

  async createFieldValue(input: { fieldId: number; entityId: number; listEntryId?: number | null; value: unknown }): Promise<AffinityFieldValue> {
    return this.request('/field-values', {
      method: 'POST',
      body: { field_id: input.fieldId, entity_id: input.entityId, value: input.value, ...(input.listEntryId ? { list_entry_id: input.listEntryId } : {}) },
    })
  }
}

function affinityErrorMessage(status: number, body: string): string {
  if (status === 401) return 'Affinity rejected the API key (401). Reconnect Affinity in Settings.'
  if (status === 403) return 'This Affinity key lacks permission for that resource (403).'
  if (status === 404) return 'Affinity record not found (404).'
  const detail = body.slice(0, 200)
  return `Affinity API error ${status}${detail ? `: ${detail}` : ''}`
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Render an Affinity note as a Markdown document for the data room.
 *
 * The header matters as much as the body: the memo agent's ingest stage reads
 * these files as evidence and cites them, so the author and date have to travel
 * with the text. Without them a claim traces back to "an Affinity note" with no
 * way to tell a founder's own words from a partner's opinion.
 */
export function renderNoteAsMarkdown(
  note: AffinityNote,
  opts: { authorName?: string; organizationName?: string }
): string {
  const date = note.created_at ? new Date(note.created_at).toISOString().slice(0, 10) : 'unknown date'
  const author = opts.authorName || 'Unknown author'
  const kind = note.type === 3 ? 'AI notetaker transcript' : 'note'

  const body = note.type === 0 ? note.content : htmlToText(note.content)

  return [
    `# Affinity ${kind} — ${opts.organizationName ?? 'company'} — ${date}`,
    '',
    `- **Source:** Affinity (note #${note.id})`,
    `- **Author:** ${author}`,
    `- **Created:** ${note.created_at}`,
    '',
    '---',
    '',
    body.trim(),
    '',
  ].join('\n')
}

/**
 * Affinity note bodies are HTML for everything except plain-text notes. We only
 * need readable text for the LLM, so strip tags rather than pulling in a parser
 * — but convert block-level tags to newlines first, otherwise paragraphs and
 * list items run together into one unreadable line.
 */
function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
