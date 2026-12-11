// A quarterly LP letter drafted from a brief (brief.ts): gathering its sources and saving the draft.
//
// Sources are the entity's portfolio as the letter generator sees it (aggregate.ts) plus the
// companies' stored updates for the quarter (company_updates). Structure and style are the fund's
// letter template (lp_letter_templates). Nothing about the fund's investors is read except their
// names, and only so they can be kept out.
//
// A draft is always a NEW letter, status draft, shared with no one: drafting never overwrites a
// letter someone has edited, completed or shared. Review, editing and sharing are the LP Letters
// page's (or lp_write_letter / lp_share_letter's), as for any other letter.

import type { SupabaseClient } from '@supabase/supabase-js'
import { aggregatePortfolioData, type PortfolioPreview } from './aggregate'
import { buildPortfolioTableHtml } from './generate'
import { contentColumns, createLetter, portfolioSummaryOf } from './service'
import { COMMON_HEADINGS, attachSources, parseLetterText, type LetterContent } from './content'
import { letterVoice, LETTER_SKILL_VERSION, type LetterVoice } from './skill'
import { splitInternal } from './internal'
import { lastFinalLetter, loadProfile, otherEntitiesCompanies } from './profile-store'
import type { LetterProfile } from './profile'
import { parseSeededProfile, seedProfilePrompt } from './seed-profile'
import { sanitizeLetterHtml } from '@/lib/sanitize'
import { done, dbFail, type Outcome } from '@/lib/service-outcome'
import { createFundAIProvider } from '@/lib/ai'
import { logAIUsage } from '@/lib/ai/usage'
import { loadPortfolioPerformance } from '@/lib/lp-templates/performance-load'
import { reportedFiguresAsOf } from '@/lib/accounting/reported-figures'
import {
  buildLetterBrief, quarterBounds, quarterEndDate, writerPrompt, sectionPrompt,
  type Figure, type LetterBrief, type LetterSourceDocument, type StoredUpdate,
} from './brief'
import { loadFundInterests } from './fund-interests'
import { letterChecks, type LetterChecks } from '@/lib/letter-reconciliation/gate'

type Admin = SupabaseClient

export interface LetterPeriod {
  vehicle: string
  year: number
  quarter: number
  yearEnd?: boolean
}

/** Updates arriving this long after quarter end, with no period of their own, count as the quarter's. */
const LATE_REPORTING_DAYS = 60

function updateInQuarter(u: any, year: number, quarter: number): boolean {
  if (u.period_year != null) {
    if (Number(u.period_year) !== year) return false
    if (u.period_quarter != null) return Number(u.period_quarter) === quarter
    if (u.period_month != null) return Math.ceil(Number(u.period_month) / 3) === quarter
    return false
  }
  const { start, end } = quarterBounds(year, quarter)
  const late = new Date(`${end}T00:00:00Z`)
  late.setUTCDate(late.getUTCDate() + LATE_REPORTING_DAYS)
  const received = String(u.received_at ?? '').slice(0, 10)
  return received >= start && received <= late.toISOString().slice(0, 10)
}

/** The quarter's stored updates per company, newest first, three at most. Sender details are not read. */
export async function quarterUpdates(admin: Admin, fundId: string, companyIds: string[], year: number, quarter: number): Promise<Map<string, StoredUpdate[]>> {
  const out = new Map<string, StoredUpdate[]>()
  if (!companyIds.length) return out
  const { data } = await (admin as any)
    .from('company_updates')
    .select('company_id, received_at, subject, period_label, period_year, period_quarter, period_month, body_current, body_original')
    .eq('fund_id', fundId)
    .in('company_id', companyIds)
    .order('received_at', { ascending: false })
    .limit(500)
  for (const u of (data ?? []) as any[]) {
    if (!updateInQuarter(u, year, quarter)) continue
    const text = String(u.body_current ?? u.body_original ?? '').trim()
    if (!text) continue
    const list = out.get(u.company_id) ?? []
    if (list.length < 3) list.push({ receivedAt: String(u.received_at), subject: u.subject ?? null, periodLabel: u.period_label ?? null, text })
    out.set(u.company_id, list)
  }
  return out
}

async function investorNames(admin: Admin, fundId: string): Promise<string[]> {
  const { data } = await (admin as any).from('lp_investors').select('name').eq('fund_id', fundId)
  return ((data ?? []) as any[]).map(r => String(r.name ?? '')).filter(Boolean)
}

/** A fund's saved letter template, or the built-in one (id null, no style guide of its own). */
export interface LetterTemplate {
  id: string | null
  name: string
  styleGuide: string | null
  examples?: string | null
  houseRules?: string | null
  structure?: string | null
  /** The calculations its letters may make from stated figures (lib/letter-verification/derived.ts). */
  derivedFigures?: string[] | null
}

const asTemplate = (t: any): LetterTemplate => ({
  id: t.id, name: t.name, styleGuide: t.style_guide, examples: t.examples ?? null, houseRules: t.house_rules ?? null, structure: t.structure ?? null,
  derivedFigures: Array.isArray(t.derived_figures) ? t.derived_figures : null,
})

const TEMPLATE_COLUMNS = 'id, name, style_guide, structure, examples, house_rules, is_default'

/**
 * The letter template whose style guide is the letter's voice: the one asked for (by id or name),
 * else the fund's default, else none, and the skill's general voice applies (skill.ts). A name that
 * matches nothing is an error, so a typo doesn't quietly fall back.
 */
export async function resolveTemplate(admin: Admin, fundId: string, ref?: string | null): Promise<LetterTemplate> {
  const read = (cols: string) => (admin as any).from('lp_letter_templates').select(cols).eq('fund_id', fundId)
  let { data, error } = await read(`${TEMPLATE_COLUMNS}, derived_figures`)
  // Before migration 20261210010000 adds derived_figures: read the template without it.
  if (error && (error.code === '42703' || /derived_figures/.test(error.message ?? ''))) ({ data } = await read(TEMPLATE_COLUMNS))
  const rows = ((data ?? []) as any[]).filter(t => t.style_guide || t.structure || t.house_rules)
  if (ref?.trim()) {
    const want = ref.trim().toLowerCase()
    const hit = rows.find(t => t.id === ref.trim() || String(t.name).toLowerCase() === want)
    if (!hit) throw new Error(`No letter template "${ref}". Templates: ${rows.map(t => t.name).join(', ') || 'none saved yet'}.`)
    return asTemplate(hit)
  }
  const def = rows.find(t => t.is_default)
  return def ? asTemplate(def) : { id: null, name: 'Default', styleGuide: null }
}

/**
 * A letter's template: the one it was created with, else (none chosen, or since deleted) the
 * fund's default, so a letter made without picking one is still written in the fund's voice.
 */
export async function templateForLetter(admin: Admin, fundId: string, templateId: string | null | undefined): Promise<LetterTemplate> {
  if (templateId) {
    try { return await resolveTemplate(admin, fundId, templateId) } catch { /* deleted: the default applies */ }
  }
  return resolveTemplate(admin, fundId, null)
}

export interface LoadedBrief {
  brief: LetterBrief
  preview: PortfolioPreview
  investorNames: string[]
  template: LetterTemplate
  voice: LetterVoice
  /** The entity's letter profile (merged over the firm-wide one). */
  profile: LetterProfile
  /** Companies of the fund this entity doesn't hold, for the cross-entity check. Never in the brief. */
  otherCompanies: string[]
  /** The quarter's reconciliation and figure set (absent on a live read for freezing a set). */
  checks?: LetterChecks
}

export interface BriefOptions {
  template?: string | null
  guidance?: string | null
  partnerNotes?: string | null
  sources?: LetterSourceDocument[]
  /** The figure set this letter was written from (lp_letters.figure_set_id); the quarter's latest when absent. */
  figureSetId?: string | null
  /** The stored letter and its saved text, so the checks can report its latest verification. */
  letterId?: string | null
  letterText?: string | null
  /**
   * Live figures only: no figure set, no checks. What a figure set is frozen from (liveBriefFigures);
   * never what a letter is written from.
   */
  live?: boolean
}

/** A letter's added source documents, as stored (lp_letters.source_documents). */
export interface StoredSourceDocument extends LetterSourceDocument {
  id: string
  added_at: string
  added_by: string | null
}

export function storedSources(x: unknown): StoredSourceDocument[] {
  return (Array.isArray(x) ? x : [])
    .filter((d: any) => d && typeof d.name === 'string' && typeof d.text === 'string')
    .map((d: any) => ({ id: String(d.id ?? d.name), name: d.name, text: d.text, added_at: String(d.added_at ?? ''), added_by: d.added_by ?? null }))
}

export async function loadLetterBrief(
  admin: Admin, fundId: string, p: LetterPeriod, opts: BriefOptions = {},
): Promise<LoadedBrief> {
  const { profile } = await loadProfile(admin, fundId, p.vehicle)
  // The entity's profile names its template when none is asked for.
  const template = opts.template
    ? await resolveTemplate(admin, fundId, opts.template)
    : await resolveTemplate(admin, fundId, profile.template_id).catch(() => resolveTemplate(admin, fundId, null))
  const voice = letterVoice(template)
  const preview = await aggregatePortfolioData(admin as any, fundId, p.year, p.quarter, p.vehicle, !!p.yearEnd)
  const ids = preview.companies.map(c => c.investment.companyId)
  const quarterEnd = quarterEndDate(p.year, p.quarter)
  const [updates, names, lastLetter, otherCompanies, gross, reportedFigures] = await Promise.all([
    quarterUpdates(admin, fundId, ids, p.year, p.quarter),
    investorNames(admin, fundId),
    lastFinalLetter(admin, fundId, p.vehicle, p.year, p.quarter),
    otherEntitiesCompanies(admin, fundId, ids),
    // The performance report's own gross returns, so the letter and the report state one figure.
    p.vehicle ? loadPortfolioPerformance(admin, fundId, p.vehicle, quarterEnd).catch(() => null) : Promise.resolve(null),
    p.vehicle ? reportedFiguresAsOf(admin, fundId, p.vehicle, quarterEnd) : Promise.resolve([]),
  ])
  const brief = buildLetterBrief({
    preview, year: p.year, quarter: p.quarter, updates, investorNames: names, voice, guidance: opts.guidance,
    partnerNotes: opts.partnerNotes, sources: opts.sources, profile, lastLetter,
    grossPerformance: gross ? { irr: gross.total.grossIrr, moic: gross.total.grossMoic } : null,
    reportedFigures,
    derivedFigures: template.derivedFigures,
  })
  if (opts.live || !p.vehicle) return { brief, preview, investorNames: names, template, voice, profile, otherCompanies }

  // The quarter's checks, and its frozen figures while a set stands: the brief's figures are then the
  // set's, so the draft, its review and its verification all use the numbers that were reconciled.
  const checks = await letterChecks(admin, fundId, { vehicle: p.vehicle, year: p.year, quarter: p.quarter, figureSetId: opts.figureSetId ?? null, letterId: opts.letterId ?? null, text: opts.letterText ?? null })
    .catch(() => undefined)
  let set: Awaited<ReturnType<typeof import('@/lib/letter-reconciliation/figure-set').getFigureSet>> = null
  if (checks?.figureSet) {
    const { getFigureSet } = await import('@/lib/letter-reconciliation/figure-set')
    set = await getFigureSet(admin, fundId, checks.figureSet.id)
  }
  if (set?.figures.brief) {
    brief.fund_figures = set.figures.brief.fund_figures
    const byCompany = new Map(set.figures.brief.companies.map(c => [c.company_id, c.figures]))
    brief.companies = brief.companies.map(c => (byCompany.has(c.company_id) ? { ...c, figures: byCompany.get(c.company_id)! } : c))
  }
  const { start } = quarterBounds(p.year, p.quarter)
  const interests = await loadFundInterests(admin, fundId, p.vehicle, start, quarterEnd).catch(() => [])
  if (interests.length) {
    // While a set stands, each interest's quarter-end figures are the set's.
    const frozen = new Map((set?.figures.holdings ?? []).filter(h => h.kind === 'fund').map(h => [h.company_id, h]))
    brief.fund_interests = interests.map(i => {
      const h = frozen.get(i.company_id)
      return h ? {
        ...i, commitment: h.commitment ?? i.commitment, paid_in_itd: h.paid_in_itd, distributions_itd: h.distributions_itd,
        calls_quarter: h.calls_quarter, distributions_quarter: h.distributions_quarter, value_at_quarter_end: h.value,
        mark_date: h.mark_date, valuation_status: h.valuation_status,
      } : i
    })
  }
  if (checks) {
    brief.checks = {
      status: checks.reconciliation?.status === 'passed' && !checks.problems.length ? 'reconciled' : 'unreconciled',
      mode: checks.mode,
      figure_set: checks.figureSet
        ? { id: checks.figureSet.id, hash: checks.figureSet.hash, frozen_at: checks.figureSet.frozenAt, stale: checks.figureSet.changesSince.length > 0 || checks.figureSet.superseded }
        : null,
      problems: checks.problems,
    }
  }
  return { brief, preview, investorNames: names, template, voice, profile, otherCompanies, checks }
}

/** The brief's own figures, read live, for freezing into a figure set. */
export async function liveBriefFigures(
  admin: Admin, fundId: string, vehicle: string, quarterEnd: string,
): Promise<{ fund_figures: Figure[]; companies: { company_id: string; figures: Figure[] }[] }> {
  const year = Number(quarterEnd.slice(0, 4))
  const quarter = Math.ceil(Number(quarterEnd.slice(5, 7)) / 3)
  const { brief } = await loadLetterBrief(admin, fundId, { vehicle, year, quarter }, { live: true })
  return { fund_figures: brief.fund_figures, companies: brief.companies.map(c => ({ company_id: c.company_id, figures: c.figures })) }
}

/** A stored letter's brief: its period, its template (or the fund's default), its guidance, notes and documents. */
export async function briefForLetter(admin: Admin, fundId: string, letter: any): Promise<LoadedBrief> {
  // The letter's own template; none (or since deleted) falls to the entity profile's, then the fund's default.
  return loadLetterBrief(admin, fundId, {
    vehicle: letter.portfolio_group, year: letter.period_year, quarter: letter.period_quarter, yearEnd: !!letter.is_year_end,
  }, {
    template: letter.template_id ? await resolveTemplate(admin, fundId, letter.template_id).then(t => t.id, () => null) : null, guidance: letter.generation_prompt, partnerNotes: letter.partner_notes ?? null,
    sources: storedSources(letter.source_documents).map(d => ({ name: d.name, text: d.text })),
    figureSetId: letter.figure_set_id ?? null,
    letterId: letter.id ?? null, letterText: letter.full_draft ?? null,
  })
}

/**
 * A letter the fund's AI could not write, with a reason the person can act on. The generate route
 * and lp_draft_letter show its message as it is, where any other failure stays generic.
 */
export class LetterDraftError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LetterDraftError'
  }
}

// Output room for the whole letter. A long letter is around 10k tokens of text, and models that
// think before they write spend part of the same budget on that, so 8k could run out before the
// first word. Kept well under what the 300-second function limit can stream.
export const LETTER_MAX_TOKENS = 20000

/** The fund's own AI provider writes the letter from the brief, in one call, in the layers of writerPrompt. */
export async function writeWithFundAI(
  admin: Admin, fundId: string, userId: string | null, brief: LetterBrief, voice: LetterVoice, guidance?: string | null,
): Promise<string> {
  const { provider, model, providerType } = await createFundAIProvider(admin as any, fundId)
  const result = await provider.createMessage({
    model,
    maxTokens: LETTER_MAX_TOKENS,
    // The brief already holds the facts and the layers hold the structure, so this is writing,
    // not reasoning: low effort keeps a thinking model from spending the budget before it writes.
    // Models without an effort setting are sent none.
    effort: 'low',
    system:
      "You write a venture fund's quarterly letter to its limited partners. You write plainly and precisely, state bad news " +
      'directly, and never add a number or claim your sources do not contain. Plain text, with a "## " line opening each section.',
    content: writerPrompt(brief, voice, guidance),
  })
  await logAIUsage(admin as any, {
    fundId, userId: userId ?? undefined, provider: providerType, model, feature: 'lp-letter-draft', usage: result.usage,
  })
  const text = result.text.trim()
  // A letter cut off at the limit is refused rather than saved: a draft that stops mid-section
  // reads as finished, and the missing sections are easy to miss.
  if (result.truncated) {
    throw new LetterDraftError(
      text
        ? 'The letter ran past the length limit and was cut off, so it was not saved. Try again with shorter guidance or fewer sources.'
        : 'The AI used its whole length limit before writing any of the letter, so nothing was saved. Try again, or pick a different model in AI settings.',
    )
  }
  return text
}

/** The letter's sections from written text, each with the sources it was written from. */
export function contentFromText(text: string, brief: LetterBrief): LetterContent {
  // Text without "## " marks is split on lines that match a heading the letter is likely to use:
  // the last final letter's sections, the profile's fixed paragraphs, and the usual section names.
  const headings = [
    ...(brief.last_final_letter?.headings ?? []),
    ...(brief.profile?.fixed_text ?? []).map(f => f.heading),
    ...COMMON_HEADINGS,
  ]
  return attachSources(parseLetterText(text, { companies: brief.companies.map(c => ({ id: c.company_id, name: c.company })), headings }), brief)
}

/**
 * Write a drafted letter's text into a letter: its sections with their sources, the copies older
 * readers use, the internal notes, and the portfolio table and summary from the books, so the PDF
 * and exports carry the same figures the draft was written from.
 */
export async function writeDraftInto(
  admin: Admin, ctx: { fundId: string; userId: string }, letterId: string, text: string,
  loaded: Pick<LoadedBrief, 'preview' | 'brief' | 'checks'>, generatedBy: 'fund_ai' | 'assistant',
): Promise<Outcome<any>> {
  const { body, internal } = splitInternal(text)
  const content = contentFromText(body ?? '', loaded.brief)
  const { data, error } = await (admin as any)
    .from('lp_letters')
    .update({
      ...contentColumns(content, ctx.userId),
      // The "Missing information" section is kept with the letter, apart from what investors see.
      internal_notes: internal,
      source: 'generated',
      generated_by: generatedBy,
      skill_version: LETTER_SKILL_VERSION,
      portfolio_table_html: sanitizeLetterHtml(buildPortfolioTableHtml(loaded.preview)) ?? '',
      portfolio_summary: portfolioSummaryOf(loaded.preview),
      status: 'draft',
      generation_error: null,
      // The figure set the draft was written from: its figures are what the letter may use.
      ...(loaded.checks?.figureSet ? { figure_set_id: loaded.checks.figureSet.id } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', letterId).eq('fund_id', ctx.fundId).select().single()
  if (error) return dbFail(error, 'lp-letters-draft')
  return done(data)
}

/** Save a drafted letter as a new letter: status draft, shared with no one. */
export async function saveDraftLetter(
  admin: Admin, ctx: { fundId: string; userId: string; visible: string[] | null },
  p: LetterPeriod, text: string, loaded: Pick<LoadedBrief, 'preview' | 'template' | 'brief' | 'checks'>, guidance?: string | null,
  generatedBy: 'fund_ai' | 'assistant' = 'fund_ai',
  given: { partnerNotes?: string | null; sources?: LetterSourceDocument[] } = {},
): Promise<Outcome<any>> {
  const created = await createLetter(admin, ctx, {
    period_year: p.year, period_quarter: p.quarter, portfolio_group: p.vehicle, is_year_end: !!p.yearEnd,
    template_id: loaded.template.id, generation_prompt: guidance?.trim() || null,
  })
  if (!created.ok) return created
  // The notes and documents it was written from stay with the letter, for a rewrite or a review later.
  if (given.partnerNotes?.trim() || given.sources?.length) {
    const at = new Date().toISOString()
    await (admin as any).from('lp_letters').update({
      partner_notes: given.partnerNotes?.trim() || null,
      source_documents: (given.sources ?? []).map((d, i) => ({ id: `src-${Date.now()}-${i}`, name: d.name, text: d.text, added_at: at, added_by: ctx.userId })),
    }).eq('id', created.value.id).eq('fund_id', ctx.fundId)
  }
  return writeDraftInto(admin, ctx, created.value.id, text, loaded, generatedBy)
}

/**
 * Rewrite one section with the fund's AI: the same layers and brief as the whole letter, the rest of
 * the letter as it stands for context, and this section's own guidance. Returns the new text only.
 */
export async function rewriteSection(
  admin: Admin, fundId: string, userId: string | null, loaded: Pick<LoadedBrief, 'brief' | 'voice'>,
  content: LetterContent, sectionId: string, guidance?: string | null, sectionGuidance?: string | null,
): Promise<string> {
  const section = content.sections.find(s => s.id === sectionId)
  if (!section) throw new Error(`No section "${sectionId}" in this letter.`)
  const { provider, model, providerType } = await createFundAIProvider(admin as any, fundId)
  const result = await provider.createMessage({
    model,
    maxTokens: 3000,
    system:
      "You rewrite one section of a venture fund's quarterly letter to its limited partners. You write plainly and precisely, " +
      'state bad news directly, and never add a number or claim your sources do not contain. Plain text, no markdown.',
    content: sectionPrompt(loaded.brief, loaded.voice, content, section, guidance, sectionGuidance),
  })
  await logAIUsage(admin as any, {
    fundId, userId: userId ?? undefined, provider: providerType, model, feature: 'lp-letter-section', usage: result.usage,
  })
  return splitInternal(result.text.replace(/^##\s+.*\n+/, '')).body?.trim() ?? ''
}

/**
 * A profile proposed from the entity's last letter as sent (or the letter named), for a person to
 * review in the profile editor. Nothing is saved.
 */
export async function proposeProfile(
  admin: Admin, fundId: string, userId: string | null, vehicle: string, letterId?: string | null,
): Promise<{ profile: LetterProfile; letter: { id: string; period: string } } | null> {
  let letter: { id: string; period: string; text: string } | null = null
  if (letterId) {
    const { data } = await (admin as any).from('lp_letters').select('id, period_label, full_draft, portfolio_group')
      .eq('fund_id', fundId).eq('id', letterId).maybeSingle()
    if (data && data.portfolio_group === vehicle && data.full_draft) letter = { id: data.id, period: data.period_label, text: splitInternal(data.full_draft).body }
  } else {
    letter = await lastFinalLetter(admin, fundId, vehicle, 9999, 4)
  }
  if (!letter) return null
  const { data: companies } = await (admin as any).from('companies').select('id, name').eq('fund_id', fundId).eq('holding_type', 'company')
  const known = ((companies ?? []) as any[]).filter(c => c.name).map(c => ({ id: String(c.id), name: String(c.name) }))
  const { provider, model, providerType } = await createFundAIProvider(admin as any, fundId)
  const result = await provider.createMessage({
    model,
    maxTokens: 4000,
    system: 'You read investor letters and extract their fixed facts exactly as written. You return JSON only.',
    content: seedProfilePrompt(letter.text, known),
  })
  await logAIUsage(admin as any, { fundId, userId: userId ?? undefined, provider: providerType, model, feature: 'lp-letter-profile-seed', usage: result.usage })
  const profile = parseSeededProfile(result.text, known.map(c => c.id))
  return profile ? { profile, letter: { id: letter.id, period: letter.period } } : null
}
