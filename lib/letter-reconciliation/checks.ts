// The eight checks behind a quarterly LP letter, as pure functions over already-loaded figures.
// The loader (run.ts) reads the books, the register, the documents and whatever the caller supplied
// (an outside trial balance and journal, an administrator's figures); each function here turns one
// part of that into check results. Nothing here fixes a break: it finds it, says what each side
// holds and where it comes from, and leaves the fix to a person.
//
// Pure: no server imports.

import { CHECK_LABELS, type CheckId, type CheckResult, type CheckStatus, type HoldingValuation, type Side } from './types'

const r2 = (n: number) => Math.round(n * 100) / 100
const DAY_MS = 86_400_000
export const DATE_WINDOW_DAYS = 5

function result(
  check: CheckId, subject: string | undefined, a: Side | null, b: Side | null, tolerance: number,
  opts: { status?: CheckStatus; cause?: string; keyPart?: string } = {},
): CheckResult {
  const difference = a && b && typeof a.value === 'number' && typeof b.value === 'number' ? r2(a.value - b.value) : null
  const status: CheckStatus = opts.status ?? (difference !== null && Math.abs(difference) <= tolerance ? 'tied' : 'open')
  return {
    key: `${check}:${opts.keyPart ?? subject ?? 'all'}`,
    check, label: CHECK_LABELS[check],
    ...(subject ? { subject } : {}),
    a, b, difference, tolerance, status,
    ...(opts.cause ? { cause: opts.cause } : {}),
  }
}

const na = (check: CheckId, cause: string): CheckResult => result(check, undefined, null, null, 0, { status: 'not_applicable', cause })
const missing = (check: CheckId, subject: string | undefined, cause: string, keyPart?: string): CheckResult =>
  result(check, subject, null, null, 0, { status: 'open', cause, keyPart })

const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS

// ---------------------------------------------------------------------------------------------
// 1. Outside ledger to books

export interface TieOutInput {
  source: 'quickbooks' | 'carta'
  /** Each mapped account that differs: ours − theirs. */
  lines: { code: string; name: string; ours: number; theirs: number; difference: number }[]
  /** Outside accounts with no mapping, and a balance. */
  unmapped: { account: string; balance: number }[]
  accountsCompared: number
}

/**
 * keeps: the outside ledgers the vehicle maps accounts from (none: not applicable). supplied: the
 * comparison with the trial balance the caller passed, per source; a source the vehicle keeps with no
 * trial balance passed is open, never not applicable.
 */
export function externalGl(keeps: ('quickbooks' | 'carta')[], supplied: TieOutInput[], tolerance: number): CheckResult[] {
  if (!keeps.length) return [na('external_gl', 'The vehicle keeps no books in an outside ledger (no QuickBooks or Carta account mapping).')]
  const out: CheckResult[] = []
  for (const source of keeps) {
    const name = source === 'quickbooks' ? 'QuickBooks' : 'Carta'
    const tie = supplied.find(t => t.source === source)
    if (!tie) {
      out.push(missing('external_gl', `${name} trial balance`,
        `The vehicle keeps books in ${name}, and no ${name} trial balance as of the quarter end was supplied. Read it with the ${name} connector and pass it to the reconciliation.`,
        source))
      continue
    }
    const breaks = tie.lines.filter(l => Math.abs(l.difference) > tolerance)
    for (const l of breaks) {
      out.push(result('external_gl', `${l.code} ${l.name}`,
        { value: l.ours, source: `Books, account ${l.code}` },
        { value: l.theirs, source: `${name} trial balance` }, tolerance, { keyPart: `${source}:${l.code}` }))
    }
    for (const u of tie.unmapped.filter(u => Math.abs(u.balance) > tolerance)) {
      out.push(result('external_gl', `${u.account} (not mapped)`, null, { value: u.balance, source: `${name} trial balance` }, tolerance, {
        status: 'open', keyPart: `${source}:unmapped:${u.account}`,
        cause: `The ${name} account has a balance and no mapping to an account in the books, so it is in neither side of the comparison. Map it on the import page.`,
      }))
    }
    if (!breaks.length && !tie.unmapped.some(u => Math.abs(u.balance) > tolerance)) {
      out.push(result('external_gl', `${name} trial balance`, { value: tie.accountsCompared, source: 'Accounts compared' }, null, tolerance, {
        status: 'tied', keyPart: source, cause: `Every mapped account ties within ${tolerance}.`,
      }))
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 2. Outside ledger completeness

export interface CompletenessInput {
  source: 'quickbooks' | 'carta'
  /** Transactions the journal holds and the books don't (a dry-run import would create them). */
  unimported: { date: string; memo: string | null; ref: string; amount: number }[]
  /** Transactions the import skips (an unmapped or excluded account): in neither ledger's comparison. */
  skipped: string[]
}

/** Imported entries dated on or before the quarter end that are still drafts. */
export interface UnpostedImport { id: string; date: string; memo: string | null; source: string }

export function glCompleteness(
  keeps: ('quickbooks' | 'carta')[], supplied: CompletenessInput[], unposted: UnpostedImport[],
): CheckResult[] {
  if (!keeps.length) return [na('gl_completeness', 'The vehicle keeps no books in an outside ledger.')]
  const out: CheckResult[] = []
  for (const source of keeps) {
    const name = source === 'quickbooks' ? 'QuickBooks' : 'Carta'
    const given = supplied.find(s => s.source === source)
    if (!given) {
      out.push(missing('gl_completeness', `${name} journal`,
        `No ${name} journal for the quarter (and since) was supplied, so unimported transactions can't be found. Read it with the ${name} connector and pass it to the reconciliation.`,
        source))
      continue
    }
    for (const t of given.unimported) {
      out.push(result('gl_completeness', `${t.date} ${t.memo ?? t.ref}`.trim(),
        { value: r2(t.amount), source: `${name} journal` }, null, 0, {
          status: 'open', keyPart: `${source}:${t.ref}`,
          cause: `In the ${name} journal and not in the books. Import it (import_journal) and post it.`,
        }))
    }
    given.skipped.forEach((s, i) => out.push(result('gl_completeness', s.slice(0, 200), null, null, 0, {
      status: 'open', keyPart: `${source}:skipped:${i}:${s.slice(0, 80)}`,
      cause: 'The import would skip this transaction, so it is in neither ledger\'s comparison.',
    })))
    if (!given.unimported.length && !given.skipped.length) {
      out.push(result('gl_completeness', `${name} journal`, null, null, 0, { status: 'tied', keyPart: source, cause: 'Every transaction in the journal is in the books.' }))
    }
  }
  for (const u of unposted) {
    out.push(result('gl_completeness', `${u.date} ${u.memo ?? ''}`.trim(), null, null, 0, {
      status: 'open', keyPart: `draft:${u.id}`,
      cause: `Imported from ${u.source} and still a draft, so it is not in the books' figures. Review and post it on the journal page.`,
    }))
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 3. Cash events, three ways

export interface CashEvent {
  id: string
  companyName: string
  kind: 'call' | 'distribution' | 'refund'
  date: string
  amount: number
  status: 'draft' | 'confirmed'
  documentId: string | null
  /** The transaction the notice produced or was linked to, with its journal entry when it has one. */
  txn: { id: string; date: string | null; amount: number; entry: { id: string; date: string; amount: number; status: string } | null } | null
  /** The notice predates the ledger's start: memo-only history, nothing to book. */
  memoOnly?: boolean
}

/** A transaction on a fund holding with no notice in the register. */
export interface UnnoticedTxn { id: string; companyName: string; type: string; date: string; amount: number }

export function cashEvents(events: CashEvent[], unnoticed: UnnoticedTxn[], window: { start: string; through: string }, tolerance: number): CheckResult[] {
  const inWindow = events.filter(e => e.date >= window.start && e.date <= window.through)
  if (!inWindow.length && !unnoticed.length) {
    return [na('cash_events', `No capital calls or distributions with fund holdings from ${window.start} through ${window.through}.`)]
  }
  const out: CheckResult[] = []
  for (const e of inWindow) {
    const subject = `${e.companyName} ${e.kind} ${e.date}`
    const notice: Side = { value: e.amount, source: e.documentId ? `Notice document ${e.documentId}` : 'Notice log (no document on file)' }
    if (e.status !== 'confirmed') {
      out.push(result('cash_events', subject, notice, null, tolerance, { status: 'open', keyPart: e.id, cause: 'The notice is recorded and not confirmed, so nothing is booked for it.' }))
      continue
    }
    if (e.memoOnly) continue
    if (!e.txn) {
      out.push(result('cash_events', subject, notice, null, tolerance, { status: 'open', keyPart: e.id, cause: 'Confirmed, with no transaction in the books.' }))
      continue
    }
    const txn: Side = { value: e.txn.amount, source: `Transaction ${e.txn.id}` }
    const problems: string[] = []
    if (Math.abs(e.txn.amount - e.amount) > tolerance) problems.push(`the transaction is ${e.txn.amount} against the notice's ${e.amount}`)
    if (e.txn.date && days(e.txn.date, e.date) > DATE_WINDOW_DAYS) problems.push(`the transaction is dated ${e.txn.date}, more than ${DATE_WINDOW_DAYS} days from the notice's ${e.date}`)
    if (!e.txn.entry) problems.push('the transaction has no journal entry')
    else {
      if (e.txn.entry.status !== 'posted') problems.push(`its journal entry is ${e.txn.entry.status}`)
      if (Math.abs(e.txn.entry.amount - e.amount) > tolerance) problems.push(`its journal entry moves ${e.txn.entry.amount}`)
      if (days(e.txn.entry.date, e.date) > DATE_WINDOW_DAYS) problems.push(`its journal entry is dated ${e.txn.entry.date}`)
    }
    if (!e.documentId) problems.push('no notice document is on file')
    out.push(result('cash_events', subject, notice, txn, tolerance, {
      keyPart: e.id,
      status: problems.length ? 'open' : 'tied',
      ...(problems.length ? { cause: `${problems.join('; ')}.`.replace(/^./, c => c.toUpperCase()) } : {}),
    }))
  }
  for (const t of unnoticed.filter(t => t.date >= window.start && t.date <= window.through)) {
    out.push(result('cash_events', `${t.companyName} ${t.type} ${t.date}`, null, { value: t.amount, source: `Transaction ${t.id}` }, tolerance, {
      status: 'open', keyPart: `txn:${t.id}`,
      cause: 'Booked in the books with no notice in the fund register. Record the notice (record_fund_notice with transaction_id) and attach the document.',
    }))
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 4. Marks to documents

export interface FundMarkInput {
  companyId: string
  name: string
  /** The newest NAV statement on or before the quarter end. */
  statement: {
    id: string; asOf: string; nav: number; documentId: string | null
    reportedContributions: number | null; reportedDistributions: number | null
  } | null
  /** What the books carry and the register holds at the statement's date. */
  booksAtStatement: { carrying: number | null; contributed: number; distributed: number } | null
  commitment: number
  /** A mark booked outside the register after the statement and on or before the quarter end. */
  laterManualMark?: { date: string; documentId: string | null } | null
}

export interface DirectMarkInput {
  companyId: string
  name: string
  kind: 'company' | 'token'
  markDate: string | null
  /** The document behind the latest mark, or a stored price for a token. */
  documentId: string | null
  priceSource?: string | null
}

export function marksToDocuments(
  funds: FundMarkInput[], directs: DirectMarkInput[], quarterEnd: string, tolerance: number,
): { checks: CheckResult[]; holdings: HoldingValuation[] } {
  const checks: CheckResult[] = []
  const holdings: HoldingValuation[] = []
  for (const f of funds) {
    const s = f.statement
    if (!s) {
      holdings.push({ companyId: f.companyId, name: f.name, kind: 'fund', markDate: null, status: 'mark_only', documentId: null })
      checks.push(result('marks_to_documents', f.name, null, null, tolerance, {
        status: 'not_applicable', keyPart: f.companyId,
        cause: 'No manager statement on or before the quarter end: carried at cost (contributed less distributed). Disclose it in the valuation note.',
      }))
      continue
    }
    const late = f.laterManualMark && f.laterManualMark.date > s.asOf ? f.laterManualMark : null
    const status = late && !late.documentId ? 'mark_only' : !s.documentId ? 'mark_only' : s.asOf === quarterEnd ? 'statement' : 'prior'
    holdings.push({ companyId: f.companyId, name: f.name, kind: 'fund', markDate: late?.date ?? s.asOf, status, documentId: s.documentId })
    const docSource = s.documentId ? `Manager statement ${s.asOf} (document ${s.documentId})` : `Manager statement ${s.asOf} (no document on file)`
    if (f.booksAtStatement?.carrying != null) {
      checks.push(result('marks_to_documents', `${f.name} NAV`, { value: r2(f.booksAtStatement.carrying), source: `Books at ${s.asOf}` }, { value: s.nav, source: docSource }, tolerance, { keyPart: `${f.companyId}:nav` }))
    }
    if (s.reportedContributions != null && f.booksAtStatement) {
      checks.push(result('marks_to_documents', `${f.name} paid-in to date`, { value: r2(f.booksAtStatement.contributed), source: `Fund register at ${s.asOf}` }, { value: s.reportedContributions, source: docSource }, tolerance, { keyPart: `${f.companyId}:paid_in` }))
    }
    if (s.reportedDistributions != null && f.booksAtStatement) {
      checks.push(result('marks_to_documents', `${f.name} distributions to date`, { value: r2(f.booksAtStatement.distributed), source: `Fund register at ${s.asOf}` }, { value: s.reportedDistributions, source: docSource }, tolerance, { keyPart: `${f.companyId}:distributions` }))
    }
    if (status !== 'statement') {
      checks.push(result('marks_to_documents', `${f.name} valuation`, { value: s.asOf, source: 'Mark date' }, null, tolerance, {
        status: 'not_applicable', keyPart: `${f.companyId}:status`,
        cause: status === 'mark_only'
          ? 'The mark has no document behind it: shown as mark only. Attach the statement, or disclose it in the valuation note.'
          : `The latest statement is dated ${s.asOf}, before the quarter end: carried at that NAV plus later cash flows. Disclose it in the valuation note.`,
      }))
    }
  }
  for (const d of directs) {
    const documented = !!d.documentId || (d.kind === 'token' && !!d.priceSource)
    const status = !documented ? 'mark_only' : d.kind === 'token' && d.markDate !== quarterEnd ? 'prior' : 'statement'
    holdings.push({ companyId: d.companyId, name: d.name, kind: d.kind, markDate: d.markDate, status, documentId: d.documentId })
    if (status !== 'statement') {
      checks.push(result('marks_to_documents', `${d.name} valuation`, { value: d.markDate, source: 'Mark date' }, null, tolerance, {
        status: 'not_applicable', keyPart: `${d.companyId}:status`,
        cause: status === 'mark_only'
          ? 'The latest mark has no document behind it: shown as mark only. Attach the document, or disclose it in the valuation note.'
          : `Priced on ${d.markDate}, not at the quarter end. Disclose it in the valuation note.`,
      }))
    }
  }
  if (!funds.length && !directs.length) checks.push(na('marks_to_documents', 'The vehicle holds nothing at the quarter end.'))
  return { checks, holdings }
}

// ---------------------------------------------------------------------------------------------
// 5. Portfolio to books

export interface PortfolioToLedgerInput {
  /** The portfolio's cost and value at the quarter end, per holding. */
  holdings: { companyId: string; name: string; cost: number; value: number }[]
  /** The books' investment accounts at the quarter end, per holding (cost: 1100-<id>, marks: 1200-<id>). */
  ledger: Map<string, { cost: number; marks: number }> | null
}

export function portfolioToLedger(input: PortfolioToLedgerInput, tolerance: number): CheckResult[] {
  if (!input.ledger) return [na('portfolio_to_ledger', 'The vehicle has no books in the app to compare the portfolio with.')]
  if (!input.holdings.length && !input.ledger.size) return [na('portfolio_to_ledger', 'Neither the portfolio nor the books hold investments at the quarter end.')]
  const out: CheckResult[] = []
  const cost = input.holdings.reduce((s, h) => s + h.cost, 0)
  const value = input.holdings.reduce((s, h) => s + h.value, 0)
  const ledgerCost = [...input.ledger.values()].reduce((s, l) => s + l.cost, 0)
  const ledgerValue = [...input.ledger.values()].reduce((s, l) => s + l.cost + l.marks, 0)
  out.push(result('portfolio_to_ledger', 'Investments at cost', { value: r2(cost), source: 'Portfolio' }, { value: r2(ledgerCost), source: 'Books, investment accounts' }, tolerance, { keyPart: 'cost' }))
  out.push(result('portfolio_to_ledger', 'Investments at fair value', { value: r2(value), source: 'Portfolio' }, { value: r2(ledgerValue), source: 'Books, investment and unrealized accounts' }, tolerance, { keyPart: 'value' }))
  const ids = new Set([...input.holdings.map(h => h.companyId), ...input.ledger.keys()])
  for (const id of ids) {
    const h = input.holdings.find(x => x.companyId === id)
    const l = input.ledger.get(id) ?? { cost: 0, marks: 0 }
    const name = h?.name ?? id
    const c = result('portfolio_to_ledger', `${name} cost`, { value: r2(h?.cost ?? 0), source: 'Portfolio' }, { value: r2(l.cost), source: `Books, cost account of ${name}` }, tolerance, { keyPart: `${id}:cost` })
    const v = result('portfolio_to_ledger', `${name} value`, { value: r2(h?.value ?? 0), source: 'Portfolio' }, { value: r2(l.cost + l.marks), source: `Books, accounts of ${name}` }, tolerance, { keyPart: `${id}:value` })
    // Holdings that tie stay out of the list; the totals above say they were compared.
    if (c.status === 'open') out.push(c)
    if (v.status === 'open') out.push(v)
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// 6. Token pricing

export interface TokenInput {
  companyId: string
  name: string
  /** What the entity's watched wallets hold at the quarter end; null with no wallet read. */
  walletUnits: number | null
  /** The units the books record. */
  recordedUnits: number | null
  price: number | null
  priceDate: string | null
  priceSource: string | null
  /** What the portfolio carries at the quarter end. */
  value: number
}

export function tokenPricing(tokens: TokenInput[], quarterEnd: string, tolerance: number): CheckResult[] {
  if (!tokens.length) return [na('token_pricing', 'The vehicle holds no digital assets.')]
  return tokens.map(t => {
    if (t.price == null) return missing('token_pricing', t.name, 'No price stored on or before the quarter end.', t.companyId)
    const units = t.walletUnits ?? t.recordedUnits
    if (units == null) return missing('token_pricing', t.name, 'No units recorded and no wallet read at the quarter end.', t.companyId)
    const unitsSource = t.walletUnits != null ? 'wallet units' : 'recorded units (no wallet read)'
    const source = `${units} ${unitsSource} × ${t.price} (${t.priceSource ?? 'price source not stored'}, ${t.priceDate ?? 'no date'})`
    const r = result('token_pricing', t.name, { value: r2(units * t.price), source }, { value: r2(t.value), source: 'Portfolio value' }, tolerance, { keyPart: t.companyId })
    if (r.status === 'tied' && (!t.priceSource || t.priceDate !== quarterEnd)) {
      return { ...r, status: 'open' as const, cause: !t.priceSource ? 'The price has no stored source.' : `The price is dated ${t.priceDate}, not the quarter end.` }
    }
    return r
  })
}

// ---------------------------------------------------------------------------------------------
// 7. Roll-forward from the last final letter

export interface RollForwardInput {
  /** The last final letter's figure set, or null (none, or sent before figure sets). */
  previous: { quarterEnd: string; nav: number | null; contributedItd: number | null; committed: number | null } | null
  previousLetter: string | null
  current: { nav: number | null; contributedItd: number | null; committed: number | null }
  /** Partners' capital activity between the two quarter ends. */
  activity: { beginning: number; contributions: number; ending: number } | null
}

export function rollForward(input: RollForwardInput, tolerance: number): CheckResult[] {
  const p = input.previous
  if (!p) {
    return [na('roll_forward', input.previousLetter
      ? `The last final letter (${input.previousLetter}) has no frozen figure set: it was sent before figure sets existed.`
      : 'No earlier final letter for this vehicle.')]
  }
  const out: CheckResult[] = []
  if (p.nav != null && input.activity) {
    out.push(result('roll_forward', 'NAV brought forward', { value: p.nav, source: `Figure set ${p.quarterEnd}` }, { value: r2(input.activity.beginning), source: 'Books, partners\' capital at the start of the period' }, tolerance, { keyPart: 'nav_open' }))
  }
  if (input.current.nav != null && input.activity) {
    out.push(result('roll_forward', 'NAV carried to this quarter', { value: input.current.nav, source: 'This quarter\'s figures' }, { value: r2(input.activity.ending), source: 'Books, partners\' capital at the quarter end' }, tolerance, { keyPart: 'nav_close' }))
  }
  if (p.contributedItd != null && input.current.contributedItd != null && input.activity) {
    out.push(result('roll_forward', 'Funded since inception', { value: input.current.contributedItd, source: 'This quarter\'s figures' }, { value: r2(p.contributedItd + input.activity.contributions), source: `Figure set ${p.quarterEnd} plus contributions since` }, tolerance, { keyPart: 'funded' }))
  }
  if (p.committed != null && input.current.committed != null && Math.abs(p.committed - input.current.committed) > tolerance) {
    out.push(result('roll_forward', 'Committed total', { value: input.current.committed, source: 'This quarter\'s figures' }, { value: p.committed, source: `Figure set ${p.quarterEnd}` }, tolerance, {
      keyPart: 'committed', cause: 'Commitments changed since the last letter: a new close, a transfer or a correction. Explain it if it is expected.',
    }))
  } else if (p.committed != null && input.current.committed != null) {
    out.push(result('roll_forward', 'Committed total', { value: input.current.committed, source: 'This quarter\'s figures' }, { value: p.committed, source: `Figure set ${p.quarterEnd}` }, tolerance, { keyPart: 'committed' }))
  }
  if (!out.length) out.push(na('roll_forward', 'The books hold no partners\' capital to roll forward.'))
  return out
}

// ---------------------------------------------------------------------------------------------
// 8. Administrator

export interface AdministratorInput {
  /** The vehicle has an administrator (its profile names one, it reports one's figures, or it was reviewed). */
  hasAdministrator: boolean
  administratorName: string | null
  /** The statement review for the quarter end, if one was run. */
  review: { id: string; signedOff: boolean; open: { key: string; subject: string; message: string; stated: number | null; expected: number | null; difference: number | null }[] } | null
  /** Figures the caller read from the administrator for the quarter end, compared with ours. */
  reference: { subject: string; theirs: number; ours: number | null; source: string }[]
}

export function administrator(input: AdministratorInput, tolerance: number): CheckResult[] {
  if (!input.hasAdministrator) return [na('administrator', 'The vehicle has no administrator on record (its profile names none, it reports no administrator figures, and it was never reviewed).')]
  const name = input.administratorName ?? 'The administrator'
  const out: CheckResult[] = []
  if (!input.review) {
    out.push(missing('administrator', 'Statement review', `No statement review of ${name}'s package for the quarter end. Run statement_review_run (or the review page) first.`, 'review'))
  } else {
    for (const f of input.review.open) {
      out.push(result('administrator', f.subject,
        f.stated != null ? { value: f.stated, source: `${name}, review ${input.review.id}` } : null,
        f.expected != null ? { value: f.expected, source: 'Books' } : null, tolerance, {
          status: 'open', keyPart: `review:${f.key}`, cause: f.message,
        }))
    }
    if (!input.review.open.length) {
      out.push(result('administrator', 'Statement review', null, null, tolerance, {
        status: 'tied', keyPart: 'review', cause: input.review.signedOff ? 'Reviewed and signed off.' : 'Reviewed, with no open errors.',
      }))
    }
  }
  for (const r of input.reference) {
    if (r.ours == null) {
      out.push(result('administrator', r.subject, { value: r.theirs, source: r.source }, null, tolerance, { status: 'open', keyPart: `ref:${r.subject}`, cause: 'The administrator states it; the app holds nothing to compare.' }))
      continue
    }
    out.push(result('administrator', r.subject, { value: r.theirs, source: r.source }, { value: r.ours, source: 'Books and portfolio' }, tolerance, { keyPart: `ref:${r.subject}` }))
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Explanations

export interface Explanation { checkKey: string; difference: number | null; note: string; by: string | null; byName?: string | null; at: string }

/**
 * An explanation applies to the open result with its key while the difference is the one explained
 * (within a cent). A changed difference reopens the break, saying it was explained before.
 */
export function applyExplanations(checks: CheckResult[], explanations: Explanation[]): CheckResult[] {
  const byKey = new Map(explanations.map(e => [e.checkKey, e]))
  return checks.map(c => {
    if (c.status !== 'open') return c
    const e = byKey.get(c.key)
    if (!e) return c
    const same = (e.difference == null && c.difference == null)
      || (e.difference != null && c.difference != null && Math.abs(e.difference - c.difference) < 0.01)
    if (!same) return { ...c, cause: `${c.cause ? `${c.cause} ` : ''}Explained on ${e.at.slice(0, 10)} at a difference of ${e.difference ?? 'none'}; it has changed since.` }
    return { ...c, status: 'explained' as const, explanation: { note: e.note, by: e.by, ...(e.byName ? { byName: e.byName } : {}), at: e.at } }
  })
}
