// Verification of an LP letter's text: the checks run on the words investors will read, against the
// frozen figure set the letter was written from and the brief's other sources.
//
// The number checks are plain code: every figure in the text is matched to a value in the figure set
// or, failing that, to the brief's sources (a company's reported KPI, a partner note); a table's total
// row must equal the sum of its rows. The narrative checks that code can settle are here too (an
// investor named, another entity's company named, a holding valued off a quarter-end statement and
// not disclosed as such). Sentences that make a claim or quote a market figure are collected for a
// reader (the fund's model, or the assistant) to judge against the sources.
//
// Pure: no server imports.

import { investorsNamed, numbersIn, type LetterBrief, type Num } from '@/lib/lp-letters/brief'
import type { FigureSetContents, FigureSetHolding, SetFigure } from '@/lib/letter-reconciliation/figure-set'
import { deriveNumber, describeDerivation, type DerivedFormula } from './derived'

export type Severity = 'failure' | 'warning'

export type FindingKind =
  | 'unmatched_number' | 'table_arithmetic' | 'stale_figures' | 'no_figure_set'
  | 'investor_named' | 'other_entity_company' | 'valuation_disclosure'
  | 'market_statistic' | 'unsourced_statement' | 'derived_figure'

export interface Finding {
  kind: FindingKind
  severity: Severity
  message: string
  /** The words it is about, to find in the letter. */
  quote?: string
  /** The section heading it sits under, when the text has "## " headings. */
  section?: string | null
  /** For a number: what it was compared with. */
  expected?: { value: number; label: string; source: string } | null
}

export interface KnownValue { value: number; label: string; source: string; kind: 'amount' | 'percent' | 'multiple' }

export interface VerificationSummary {
  status: 'passed' | 'failed'
  failures: number
  warnings: number
  numbers: { checked: number; fromFigureSet: number; fromSources: number; derived?: number; unmatched: number }
  tables: number
}

/** Sentences for a reader to judge: what the code cannot settle. */
export interface NarrativeCandidate { section: string | null; sentence: string; why: 'claim' | 'market_statistic' }

const SECTION = /^##\s+(.+)$/gm
const MARKET = /\b(market|outlook|environment|landscape|macro|industry|economy|sector)\b/i
const CLAIM = /\b(leading|largest|first|best|fastest|record|#\s?1|number one|only|unique|dominant|top)\b/i
const CITED = /\b(according to|per |source[sd]?:?|reported by|data from|cited by)\b|\(\s*[A-Z][^()]{1,60}\d{4}\s*\)/i
const DISCLOSED = /\b(statement|estimat\w*|mark(ed)?|as of|prior quarter|most recent|latest available|unaudited|carried at|reported (nav|value)|valuation (date|note))\b/i

function sectionAt(text: string, index: number): string | null {
  let current: string | null = null
  SECTION.lastIndex = 0
  for (const m of text.matchAll(SECTION)) {
    if ((m.index ?? 0) > index) break
    current = m[1].trim()
  }
  return current
}

function sentenceAt(text: string, index: number): string {
  const start = Math.max(text.lastIndexOf('\n', index), ...['. ', '! ', '? '].map(p => text.lastIndexOf(p, index) + 1))
  const ends = ['\n', '. ', '! ', '? '].map(p => text.indexOf(p, index)).filter(i => i >= 0)
  const end = ends.length ? Math.min(...ends) + 1 : text.length
  return text.slice(start, end).trim().slice(0, 240)
}

function sentences(text: string): { sentence: string; index: number }[] {
  const out: { sentence: string; index: number }[] = []
  const re = /[^.!?\n]+[.!?]?/g
  for (const m of text.matchAll(re)) {
    const s = m[0].trim()
    if (s.length > 12) out.push({ sentence: s, index: m.index ?? 0 })
  }
  return out
}

const setFig = (f: SetFigure | undefined, label: string, out: KnownValue[], kind: KnownValue['kind'] = 'amount') => {
  if (!f || typeof f.value !== 'number') return
  out.push({ value: kind === 'percent' ? f.value * 100 : f.value, label, source: `${f.source}, ${f.as_of}`, kind })
}

/** Every value in the figure set, as a letter might print it. */
export function knownValues(set: FigureSetContents | null): KnownValue[] {
  if (!set) return []
  const out: KnownValue[] = []
  const v = set.vehicle
  setFig(v.committed, 'Committed capital', out)
  setFig(v.pct_called, 'Called, % of commitments', out, 'percent')
  setFig(v.contributions_itd, 'Contributions since inception', out)
  setFig(v.distributions_itd, 'Distributions since inception', out)
  setFig(v.investments_cost, 'Investments at cost', out)
  setFig(v.investments_value, 'Investments at fair value', out)
  setFig(v.cash, 'Cash', out)
  setFig(v.nav, 'NAV', out)
  for (const h of set.holdings) holdingValues(h, out)
  for (const f of set.brief?.fund_figures ?? []) for (const n of numbersIn(f.value)) out.push({ value: n.value, label: f.label, source: `${f.source ?? 'Brief'}${f.as_of ? `, ${f.as_of}` : ''}`, kind: kindOf(n) })
  for (const c of set.brief?.companies ?? []) {
    const name = set.holdings.find(h => h.company_id === c.company_id)?.name ?? 'Company'
    for (const f of c.figures) for (const n of numbersIn(f.value)) out.push({ value: n.value, label: `${name}: ${f.label}`, source: 'Figure set', kind: kindOf(n) })
  }
  return out
}

function holdingValues(h: FigureSetHolding, out: KnownValue[]) {
  const src = `${h.source}, ${h.as_of}`
  const add = (value: number | null, label: string, kind: KnownValue['kind'] = 'amount') => {
    if (value == null || !Number.isFinite(value) || value === 0) return
    out.push({ value, label: `${h.name}: ${label}`, source: src, kind })
  }
  add(h.value, 'value')
  add(h.cost, 'cost')
  add(h.commitment, 'commitment')
  add(h.paid_in_itd, 'paid in')
  add(h.distributions_itd, 'distributions')
  add(h.calls_quarter, 'calls this quarter')
  add(h.distributions_quarter, 'distributions this quarter')
  add(h.multiple, 'multiple', 'multiple')
}

const kindOf = (n: Num): KnownValue['kind'] => n.percent ? 'percent' : n.multiple ? 'multiple' : 'amount'

/** The brief's sources other than the figure set, as numbers: KPIs, notes, documents, the last letter. */
export function sourceNumbers(brief: LetterBrief): Num[] {
  const { instructions: _i, skill: _s, checks: _c, ...sources } = brief as any
  return numbersIn(JSON.stringify(sources))
}

const near = (n: Num, value: number) => Math.abs(n.value - value) <= Math.max(n.tol, Math.abs(value) * 1e-9 + 0.005)

export function checkNumbers(
  text: string, known: KnownValue[], sources: Num[],
  /** The calculations the fund's letter template allows (derived.ts); none by default. */
  allowed: DerivedFormula[] = [],
): { findings: Finding[]; stats: VerificationSummary['numbers'] } {
  const findings: Finding[] = []
  const stats = { checked: 0, fromFigureSet: 0, fromSources: 0, derived: 0, unmatched: 0 }
  // What an allowed calculation may start from: the amounts in the set, then the sources' amounts.
  const inputs = allowed.length
    ? [
        ...known.filter(k => k.kind === 'amount').map(k => ({ value: k.value, label: k.label })),
        // Small bare numbers in the sources (years, counts) would pair into anything: amounts only.
        ...sources.filter(s => !s.percent && !s.multiple && s.value >= 1000).map(s => ({ value: s.value, label: 'a source figure' })),
      ]
    : []
  for (const n of numbersIn(text)) {
    stats.checked++
    const kind = kindOf(n)
    const hit = known.find(k => (k.kind === kind || (kind === 'amount' && k.kind !== 'percent')) && near(n, k.value))
    if (hit) { stats.fromFigureSet++; continue }
    if (sources.some(s => Math.abs(s.value - n.value) <= Math.max(n.tol, s.tol))) { stats.fromSources++; continue }
    const section = sectionAt(text, n.index)
    const derived = deriveNumber(n, kind, inputs, allowed)
    if (derived) {
      stats.derived++
      findings.push({
        kind: 'derived_figure', severity: 'warning', section, quote: n.raw,
        message: `"${n.raw}" is a derived figure (${derived.formula}, which the fund's template allows): ${describeDerivation(derived)}. Check that the letter names both inputs.`,
      })
      continue
    }
    stats.unmatched++
    const sentence = sentenceAt(text, n.index)
    // A market figure with its source named is the partners' to stand behind: a warning to check, not a failure.
    const market = !!section && MARKET.test(section)
    findings.push(market && CITED.test(sentence)
      ? { kind: 'market_statistic', severity: 'warning', section, quote: n.raw, message: `"${n.raw}" is a market figure with a cited source outside Hemrock. Check it against that source.` }
      : { kind: 'unmatched_number', severity: 'failure', section, quote: n.raw, message: `"${n.raw}" matches nothing in the figure set or the letter's sources.` })
  }
  return { findings, stats }
}

/** Tables written as "A | B | C" rows: each total row must equal the sum of the rows above it. */
export function checkTables(text: string): { findings: Finding[]; tables: number } {
  const findings: Finding[] = []
  let tables = 0
  const lines = text.split('\n')
  let block: string[][] = []
  const flush = (at: number) => {
    if (block.length >= 3) {
      tables++
      let rows: string[][] = []
      for (const row of block) {
        if (/^total\b/i.test(row[0].trim())) {
          const cols = Math.max(...block.map(r => r.length))
          for (let c = 1; c < cols; c++) {
            const total = numbersIn(row[c] ?? '')[0]
            const parts = rows.map(r => numbersIn(r[c] ?? '')[0]).filter(Boolean) as Num[]
            if (!total || parts.length < 2) continue
            const sum = parts.reduce((s, p) => s + (/^\(.*\)$/.test(p.raw) ? -p.value : p.value), 0)
            const tol = parts.reduce((s, p) => s + p.tol, total.tol)
            if (Math.abs(sum - total.value) > tol) {
              findings.push({
                kind: 'table_arithmetic', severity: 'failure', section: sectionAt(text, at), quote: `${row[0].trim()} | ${row[c].trim()}`,
                message: `The table's ${row[0].trim()} (${total.raw}) is not the sum of its rows (${sum.toLocaleString('en-US', { maximumFractionDigits: 2 })}).`,
              })
            }
          }
          rows = []
        } else rows.push(row)
      }
    }
    block = []
  }
  let offset = 0
  lines.forEach(line => {
    if (line.includes('|')) block.push(line.split('|').map(c => c.trim()).filter((c, i, a) => !(c === '' && (i === 0 || i === a.length - 1))))
    else flush(offset)
    offset += line.length + 1
  })
  flush(offset)
  return { findings, tables }
}

/** Code-settled narrative checks: names, and valuations that need a disclosure. */
export function checkNarrative(
  text: string, brief: LetterBrief, opts: { investorNames: string[]; otherCompanies: string[]; set: FigureSetContents | null },
): Finding[] {
  const findings: Finding[] = []
  for (const n of investorsNamed(text, brief, opts.investorNames)) {
    findings.push({ kind: 'investor_named', severity: 'failure', quote: n, message: `Names an investor in the fund (${n}).` })
  }
  for (const c of opts.otherCompanies) {
    if (c.length < 3) continue
    const re = new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
    const m = re.exec(text)
    if (m && !(sectionAt(text, m.index) && MARKET.test(sectionAt(text, m.index)!))) {
      findings.push({ kind: 'other_entity_company', severity: 'failure', quote: c, section: sectionAt(text, m.index), message: `Names ${c}, which this entity does not hold.` })
    }
  }
  for (const h of opts.set?.holdings ?? []) {
    if (h.valuation_status === 'statement' || h.name.length < 3) continue
    const re = new RegExp(`\\b${h.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi')
    const hits = [...text.matchAll(re)]
    if (!hits.length) continue
    const disclosed = hits.some(m => DISCLOSED.test(sentenceAt(text, m.index ?? 0)))
      || sentences(text).some(s => /valuation/i.test(s.sentence) && s.sentence.toLowerCase().includes(h.name.toLowerCase()) && DISCLOSED.test(s.sentence))
    if (!disclosed) {
      findings.push({
        kind: 'valuation_disclosure', severity: 'failure', quote: h.name, section: sectionAt(text, hits[0].index ?? 0),
        message: h.valuation_status === 'prior'
          ? `${h.name} is valued from a statement dated ${h.mark_date ?? 'before the quarter end'}, not the quarter end. Say so where it is named, or in the valuation note.`
          : `${h.name}'s value is a mark with no document behind it. Say so where it is named, or in the valuation note.`,
      })
    }
  }
  return findings
}

/** Sentences a reader must judge: claims, and market figures. */
export function narrativeCandidates(text: string): NarrativeCandidate[] {
  const out: NarrativeCandidate[] = []
  for (const { sentence, index } of sentences(text)) {
    if (/^##/.test(sentence)) continue
    const section = sectionAt(text, index)
    if (section && MARKET.test(section) && numbersIn(sentence).length) out.push({ section, sentence, why: 'market_statistic' })
    else if (CLAIM.test(sentence)) out.push({ section, sentence, why: 'claim' })
  }
  return out.slice(0, 40)
}

export function summarize(findings: Finding[], numbers: VerificationSummary['numbers'], tables: number): VerificationSummary {
  const failures = findings.filter(f => f.severity === 'failure').length
  return { status: failures ? 'failed' : 'passed', failures, warnings: findings.length - failures, numbers, tables }
}
