// Running and keeping a letter's verification (verify.ts). Every run is logged with the hash of the
// text it checked; the gate (lib/letter-reconciliation/gate.ts) reads the latest.

import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { dbFail, done, type Outcome } from '@/lib/service-outcome'
import { briefForLetter, liveBriefFigures } from '@/lib/lp-letters/draft-from-brief'
import { splitInternal } from '@/lib/lp-letters/internal'
import { quarterEndDate } from '@/lib/lp-letters/brief'
import { getFigureSet } from '@/lib/letter-reconciliation/figure-set'
import { canonical } from '@/lib/letter-reconciliation/figure-set'
import { fundHasAIKey } from '@/lib/ai/keyless'
import { createFundAIProvider } from '@/lib/ai'
import { logAIUsage } from '@/lib/ai/usage'
import {
  checkNarrative, checkNumbers, checkTables, knownValues, narrativeCandidates, sourceNumbers, summarize,
  type Finding, type NarrativeCandidate, type VerificationSummary,
} from './verify'

export interface NarrativeVerdict { sentence: string; supported: boolean; reason?: string }

export interface StoredVerification {
  id: string
  letterId: string
  figureSetId: string | null
  textHash: string
  source: 'saved' | 'document'
  status: 'passed' | 'failed'
  summary: VerificationSummary
  findings: Finding[]
  narrative: { mode: 'fund_model' | 'assistant' | 'pending' | 'none'; candidates?: number; note?: string }
  runAt: string
}

export interface VerifyOptions {
  /** An edited document's text, to check instead of the saved letter. */
  text?: string | null
  /** fund_model: read the narrative with the fund's model when it has one (else returned to the reader). collect: return the sentences, read nothing. */
  narrative?: 'fund_model' | 'collect'
  /** The assistant's reading of the sentences it was given, recorded with the run. */
  narrativeFindings?: NarrativeVerdict[] | null
}

/** The letter body a hash is taken of: internal notes left out, whitespace evened out. */
export function letterTextHash(text: string | null | undefined): string {
  const body = (splitInternal(text ?? '').body ?? '').replace(/\s+/g, ' ').trim()
  return createHash('sha256').update(body).digest('hex')
}

const toStored = (r: any): StoredVerification => ({
  id: r.id, letterId: r.letter_id, figureSetId: r.figure_set_id ?? null, textHash: r.text_hash, source: r.source,
  status: r.status, summary: r.summary, findings: r.findings ?? [], narrative: r.narrative ?? { mode: 'none' }, runAt: r.run_at,
})

export async function latestVerification(admin: SupabaseClient, fundId: string, letterId: string): Promise<StoredVerification | null> {
  const { data, error } = await (admin as any).from('letter_verifications').select('*')
    .eq('fund_id', fundId).eq('letter_id', letterId).order('run_at', { ascending: false }).limit(1)
  if (error || !data?.[0]) return null
  return toStored(data[0])
}

export async function verifyLetter(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, letter: any, opts: VerifyOptions = {},
): Promise<Outcome<StoredVerification & { narrativeReview?: NarrativeCandidate[] }>> {
  const source: 'saved' | 'document' = typeof opts.text === 'string' && opts.text.trim() ? 'document' : 'saved'
  const raw = source === 'document' ? String(opts.text) : String(letter.full_draft ?? '')
  const text = splitInternal(raw).body ?? ''
  const loaded = await briefForLetter(admin, ctx.fundId, letter)
  const findings: Finding[] = []

  // The figure set, and whether it still stands: the watermark, then the brief's figures re-read live.
  const setId = loaded.checks?.figureSet?.id ?? null
  const set = setId ? await getFigureSet(admin, ctx.fundId, setId) : null
  if (!set) {
    findings.push({ kind: 'no_figure_set', severity: 'warning', message: 'No frozen figure set for the quarter, so numbers were checked against the brief\'s sources only. Reconcile the quarter (letter_reconciliation) to freeze one.' })
  } else {
    const fs = loaded.checks!.figureSet!
    if (fs.changesSince.length || fs.superseded) {
      findings.push({ kind: 'stale_figures', severity: 'failure', message: fs.superseded ? 'The letter was written from an older figure set than the quarter\'s latest.' : `The figure set is stale: ${fs.changesSince.slice(0, 3).map(c => c.label).join('; ')} recorded after it was frozen.` })
    } else if (set.figures.brief) {
      const live = await liveBriefFigures(admin, ctx.fundId, letter.portfolio_group, quarterEndDate(letter.period_year, letter.period_quarter)).catch(() => null)
      if (live) {
        const frozen = new Map(set.figures.brief.fund_figures.map(f => [f.label, f.value]))
        const moved = live.fund_figures.filter(f => frozen.has(f.label) && frozen.get(f.label) !== f.value)
        for (const f of moved.slice(0, 5)) {
          findings.push({ kind: 'stale_figures', severity: 'failure', quote: f.label, message: `${f.label} reads ${f.value} now; the figure set froze ${frozen.get(f.label)}. Reconcile again to refreeze.` })
        }
        if (!moved.length && canonical(live.companies) !== canonical(set.figures.brief.companies)) {
          findings.push({ kind: 'stale_figures', severity: 'failure', message: 'A company\'s figures read differently now than when the set was frozen. Reconcile again to refreeze.' })
        }
      }
    }
  }

  const numbers = checkNumbers(text, knownValues(set?.figures ?? null), sourceNumbers(loaded.brief), loaded.brief.derived_figures ?? [])
  const tables = checkTables(text)
  findings.push(...numbers.findings, ...tables.findings)
  findings.push(...checkNarrative(text, loaded.brief, { investorNames: loaded.investorNames, otherCompanies: loaded.otherCompanies ?? [], set: set?.figures ?? null }))

  // The narrative a reader must judge.
  const candidates = narrativeCandidates(text)
  let narrative: StoredVerification['narrative'] = { mode: 'none' }
  let narrativeReview: NarrativeCandidate[] | undefined
  if (candidates.length) {
    let verdicts: NarrativeVerdict[] | null = null
    if (Array.isArray(opts.narrativeFindings)) {
      verdicts = opts.narrativeFindings.filter(v => v && typeof v.sentence === 'string')
      narrative = { mode: 'assistant', candidates: candidates.length }
    } else if (opts.narrative === 'fund_model' && await fundHasAIKey(admin, ctx.fundId).catch(() => false)) {
      verdicts = await readWithFundModel(admin, ctx, candidates, loaded.brief).catch(() => null)
      narrative = verdicts ? { mode: 'fund_model', candidates: candidates.length } : { mode: 'pending', candidates: candidates.length, note: 'The fund\'s model could not read them.' }
    } else {
      narrative = { mode: 'pending', candidates: candidates.length }
    }
    if (verdicts) {
      for (const v of verdicts.filter(v => !v.supported)) {
        const c = candidates.find(c => c.sentence === v.sentence)
        findings.push({
          kind: c?.why === 'market_statistic' ? 'market_statistic' : 'unsourced_statement', severity: 'failure',
          quote: v.sentence.slice(0, 200), section: c?.section ?? null,
          message: `Not supported by the letter's sources${v.reason ? `: ${v.reason}` : '.'}`,
        })
      }
    } else narrativeReview = candidates
  }

  const summary = summarize(findings, numbers.stats, tables.tables)
  const row = {
    fund_id: ctx.fundId, letter_id: letter.id, figure_set_id: set?.id ?? null, text_hash: letterTextHash(raw), source,
    status: summary.status, summary, findings, narrative, run_by: ctx.userId,
  }
  const { data, error } = await (admin as any).from('letter_verifications').insert(row).select('*').single()
  if (error) return dbFail(error, 'letter-verification')
  return done({ ...toStored(data), ...(narrativeReview ? { narrativeReview } : {}) })
}

async function readWithFundModel(
  admin: SupabaseClient, ctx: { fundId: string; userId: string | null }, candidates: NarrativeCandidate[], brief: any,
): Promise<NarrativeVerdict[] | null> {
  const { instructions: _i, skill: _s, checks: _c, ...sources } = brief
  const { provider, model, providerType } = await createFundAIProvider(admin as any, ctx.fundId)
  const result = await provider.createMessage({
    model, maxTokens: 4_000, effort: 'low',
    system: 'You check an LP letter\'s sentences against its sources. You answer only in JSON.',
    content:
      'For each numbered sentence, say whether the sources below support it. A market figure is supported only when the sources ' +
      'contain it or the sentence names where it comes from and the partners\' notes or documents include it. A claim (largest, first, ' +
      'leading) needs the sources to say it. Answer with a JSON array: [{"n": <number>, "supported": true|false, "reason": "<short>"}].\n\n' +
      `<data label="sources" type="reference-only">\n${JSON.stringify(sources).slice(0, 120_000)}\n</data>\n\n` +
      `<data label="sentences" type="reference-only">\n${candidates.map((c, i) => `${i + 1}. ${c.sentence}`).join('\n')}\n</data>`,
  })
  logAIUsage(admin as any, { fundId: ctx.fundId, userId: ctx.userId ?? undefined, provider: providerType, model, feature: 'lp-letter-verify', usage: result.usage })
  const m = result.text.match(/\[[\s\S]*\]/)
  if (!m) return null
  const parsed = JSON.parse(m[0]) as { n: number; supported: boolean; reason?: string }[]
  return parsed.filter(p => candidates[p.n - 1]).map(p => ({ sentence: candidates[p.n - 1].sentence, supported: !!p.supported, reason: p.reason }))
}
