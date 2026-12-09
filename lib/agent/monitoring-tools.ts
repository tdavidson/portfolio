// Handlers for the PORTFOLIO MONITORING tools (monitoring-tools-manifest.ts). Each calls the same
// service as the app: lib/companies/contacts.ts and lib/requests/completeness.ts.

import type { AgentToolHandler } from '@/lib/accounting/agent-tools'
import { resolveCompany } from '@/lib/agent/portfolio-tools'
import { listContacts, parseContacts, parsePastedContacts, saveContacts } from '@/lib/companies/contacts'
import { loadCompleteness } from '@/lib/requests/completeness'
import { lastEndedQuarter } from '@/lib/requests/response-status'
import { isoDate } from '@/lib/reminders/dates'
import { visibleCompanyIds } from '@/lib/access/scope'

export const MONITORING_HANDLERS: Record<string, AgentToolHandler> = {
  company_contacts: async (ctx, input) => {
    const company = await resolveCompany(ctx.admin, ctx.fundId, String(input?.company ?? ''), ctx.access)
    return { company: company.name, contacts: await listContacts(ctx.admin, ctx.fundId, company.id) }
  },

  company_contacts_save: async (ctx, input) => {
    const company = await resolveCompany(ctx.admin, ctx.fundId, String(input?.company ?? ''), ctx.access)
    let list: unknown = input?.contacts
    let skipped: string[] = []
    if (typeof input?.pasted === 'string') {
      const current = await listContacts(ctx.admin, ctx.fundId, company.id)
      const pasted = parsePastedContacts(input.pasted)
      skipped = pasted.skipped
      const byEmail = new Map(current.map(c => [c.email, c]))
      for (const c of pasted.contacts) byEmail.set(c.email, { ...byEmail.get(c.email), ...c, isPrimary: byEmail.get(c.email)?.isPrimary ?? false })
      list = [...byEmail.values()]
    }
    if (list === undefined) throw new Error('Pass contacts (the whole list) or pasted rows.')
    const parsed = parseContacts(list)
    if ('error' in parsed) throw new Error(parsed.error)
    const contacts = await saveContacts(ctx.admin, ctx.fundId, company.id, parsed.value)
    return { company: company.name, contacts, ...(skipped.length ? { skipped } : {}) }
  },

  metric_completeness: async (ctx, input) => {
    const fallback = lastEndedQuarter(isoDate(new Date()))
    const year = Number.isInteger(input?.year) ? Number(input.year) : fallback.year
    const quarter = Number.isInteger(input?.quarter) ? Number(input.quarter) : fallback.quarter
    if (quarter < 1 || quarter > 4) throw new Error('quarter must be 1 to 4.')
    const grid = await loadCompleteness(ctx.admin, ctx.fundId, { year, quarter }, await visibleCompanyIds(ctx.admin, ctx.access))
    const rows = input?.only_missing === true ? grid.rows.filter(r => r.missing > 0) : grid.rows
    return {
      period: grid.period,
      companies: rows.map(r => ({
        company: r.company,
        reportingContacts: r.reportingContacts,
        received: r.cells.filter(c => c.status === 'received').map(c => c.metric),
        inReview: r.cells.filter(c => c.status === 'review').map(c => c.metric),
        missing: r.cells.filter(c => c.status === 'missing').map(c => c.metric),
      })),
    }
  },
}
