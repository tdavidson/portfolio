// Derived figures a fund allows in its letters. By default a letter states only figures its sources
// state; a fund's letter template may allow a short list of plain calculations from those figures
// (lp_letter_templates.derived_figures). The writer is told which, and verification accepts a number
// that one allowed calculation produces from two figures in the set, as a warning to check, never
// silently.
//
// Pure: no server imports.

import type { Num } from '@/lib/lp-letters/brief'

export const DERIVED_FORMULAS = {
  multiple: 'A multiple of one amount over another (value ÷ cost, distributions ÷ paid-in), as "1.8x".',
  percent_change: 'The percent change from one amount to another (this quarter\'s NAV against last quarter\'s).',
  share: 'One amount as a percent of another (a holding\'s share of NAV, called capital as a share of commitments).',
  sum: 'The total of two amounts the sources state.',
  difference: 'The difference between two amounts the sources state (unrealized gain = value − cost).',
} as const

export type DerivedFormula = keyof typeof DERIVED_FORMULAS

export const DERIVED_FORMULA_KEYS = Object.keys(DERIVED_FORMULAS) as DerivedFormula[]

/** The allowed list from a stored or submitted value: known keys only, each once, in catalogue order. */
export function parseDerivedFormulas(raw: unknown): DerivedFormula[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : []
  const want = new Set(list.map(x => String(x).trim()))
  return DERIVED_FORMULA_KEYS.filter(k => want.has(k))
}

/** The rule line for the writer: none allowed (the default) or the fund's list. */
export function derivedRule(allowed: DerivedFormula[]): string {
  if (!allowed.length) {
    return '- Do not add any number or claim that is not in the brief, and do not derive new figures (no growth rates or totals the ' +
      'sources do not state).'
  }
  return '- Do not add any number or claim that is not in the brief. The fund allows these calculations from figures the brief ' +
    `states, and no others: ${allowed.map(k => `${k} (${DERIVED_FORMULAS[k]})`).join('; ')}. Name both inputs in the same ` +
    'sentence, and never apply one to a fund performance figure (net or gross IRR, TVPI, DPI, MOIC).'
}

export interface Input { value: number; label: string }

export interface Derivation { formula: DerivedFormula; a: Input; b: Input; value: number }

type Kind = 'amount' | 'percent' | 'multiple'

/** Inputs worth pairing: positive amounts, each value once, capped so the search stays small. */
function distinct(inputs: Input[], cap = 250): Input[] {
  const seen = new Set<string>()
  const out: Input[] = []
  for (const i of inputs) {
    if (!Number.isFinite(i.value) || i.value <= 0) continue
    const key = i.value.toFixed(2)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(i)
    if (out.length >= cap) break
  }
  return out
}

/**
 * An allowed calculation over two inputs that gives `n`, or null. A multiple is matched only by a
 * multiple, a percent only by a percent change or share, an amount only by a sum or difference.
 */
export function deriveNumber(n: Num, kind: Kind, inputs: Input[], allowed: DerivedFormula[]): Derivation | null {
  if (!allowed.length) return null
  const xs = distinct(inputs)
  const near = (v: number) => Math.abs(v - n.value) <= n.tol
  const has = (f: DerivedFormula) => allowed.includes(f)
  for (const a of xs) {
    for (const b of xs) {
      if (a === b) continue
      if (kind === 'multiple' && has('multiple') && near(a.value / b.value)) return { formula: 'multiple', a, b, value: a.value / b.value }
      if (kind === 'percent') {
        if (has('percent_change') && near(Math.abs((a.value - b.value) / b.value) * 100)) return { formula: 'percent_change', a, b, value: ((a.value - b.value) / b.value) * 100 }
        if (has('share') && a.value < b.value && near((a.value / b.value) * 100)) return { formula: 'share', a, b, value: (a.value / b.value) * 100 }
      }
      if (kind === 'amount') {
        // Amounts in a letter are often rounded ("$4.2 million"); the number's own tolerance covers that.
        if (has('sum') && a.value < b.value && near(a.value + b.value)) return { formula: 'sum', a, b, value: a.value + b.value }
        if (has('difference') && a.value > b.value && near(a.value - b.value)) return { formula: 'difference', a, b, value: a.value - b.value }
      }
    }
  }
  return null
}

/** How a derivation reads in a finding. */
export function describeDerivation(d: Derivation): string {
  const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
  switch (d.formula) {
    case 'multiple': return `${d.a.label} (${fmt(d.a.value)}) ÷ ${d.b.label} (${fmt(d.b.value)})`
    case 'percent_change': return `the change from ${d.b.label} (${fmt(d.b.value)}) to ${d.a.label} (${fmt(d.a.value)})`
    case 'share': return `${d.a.label} (${fmt(d.a.value)}) as a share of ${d.b.label} (${fmt(d.b.value)})`
    case 'sum': return `${d.a.label} (${fmt(d.a.value)}) + ${d.b.label} (${fmt(d.b.value)})`
    case 'difference': return `${d.a.label} (${fmt(d.a.value)}) − ${d.b.label} (${fmt(d.b.value)})`
  }
}
