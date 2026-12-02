'use client'

import { SettlementReviewAction } from '@/components/accounting/settlement-review'

import { useCallback, useRef, useEffect, useMemo, useState } from 'react'
import { useLpPortalEnabled, useIsAdmin } from '@/components/feature-visibility-context'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { capitalActionFromParam } from '@/lib/accounting/capital-action'
import { parseRegisterSheet, type RegisterPayment } from '@/lib/accounting/register-sheet'
import { Loader2, Check, AlertTriangle, Landmark, ChevronRight, Share2, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { useCurrency, formatCurrencyPrice } from '@/components/currency-context'
import { useLedgerFetch, useFundSeg, useVehicle } from '@/components/accounting-vehicle'
import { type PeriodPreset } from '@/lib/accounting/statement-period'
import { BASIS_LABELS, STATEMENT_BASES, type StatementBasis } from '@/lib/accounting/statement-basis'
import { PeriodPicker } from '@/components/accounting/period-picker'
import { NoticeAction } from '@/components/accounting/notice-action'
import { IlpaDownload } from '@/components/accounting/ilpa-download'
import { DistributionWorkbookLink, DistributionSignOff, DistributionVoid, DistributionAdminCheck, type AdminCheck, type SignOff } from '@/components/accounting/distribution-review'
import { PartnerBankDetails, DistributionPayoutLink } from '@/components/accounting/partner-bank-details'
import { ReceiptAction } from '@/components/accounting/receipt-action'
import { CallActivity } from '@/components/accounting/call-activity'
import { RecordChecklists } from '@/components/checklists/record-checklists'
import { ReconciliationPanel } from './reconciliation-panel'
import { GpPanel } from './gp-panel'
import { CreditFacilityPanel } from './credit-facility-panel'
import { useCanRead, useCanWrite } from '@/components/access-context'
import { CapitalRollforwardTable, type Row } from '@/components/accounting/capital-rollforward-table'
import { EmptyState } from '@/components/ui/empty-state'

type LineStatus = 'open' | 'partial' | 'settled'
interface CallLine { manualSettled?: number; settlementReview?: string; id: string; lpEntityId: string; name: string; amount: number; settled: number; outstanding: number; status: LineStatus; settledOn: string | null; ack?: { at: string; wiredOn: string | null; reference: string | null } | null
  /** Calls: charges collected with the line, and what an advance met. Distributions: deductions taken. */
  charges?: { amount: number; description: string }[]; advanceApplied?: number; deductions?: { amount: number; description: string }[] }
interface RegisterStatus { settlementReview?: string; status: LineStatus; settled: number; outstanding: number; overdue: boolean }
interface CallRow extends RegisterStatus { id: string; callDate: string; dueDate: string | null; description: string | null; scope: string; total: number; lines: CallLine[] }
interface Tiers { returnOfCapital: number; preferred: number; catchUp: number; carry: number; profitToLP: number; toLP: number; toGP: number }
interface DistLine extends CallLine { role: 'lp' | 'carry' }
interface DistRow extends RegisterStatus {
  distributionId: string; date: string; description: string | null; total: number; lpTotal: number; carryTotal: number
  splitMethod: 'waterfall' | 'pro_rata' | 'manual'; tiers: Tiers | null; lines: DistLine[]
  signOff?: SignOff | null
  adminCheck?: AdminCheck | null
}
interface DistPreview {
  method: 'waterfall' | 'pro_rata' | 'manual'
  lines: { lpEntityId: string; amount: number }[]
  carryLines: { lpEntityId: string; amount: number }[]
  tiers: Tiers
  warnings: string[]
  names: Record<string, string>
  suggestedCharacter: { returnOfCapital: number; realizedGain: number; income: number }
  lineBreakdown?: { lpEntityId: string; returnOfCapital: number; preferred: number; profit: number }[]
  terms: { kind: string; carryRate: number; prefRate: number; recipients: string[] }
  /** The pre-declare checks (lib/accounting/distribution-check.ts). */
  checks?: {
    missing: { field: string; label: string; why: string; required: boolean }[]
    flags: { code: string; severity: 'blocker' | 'warning'; message: string }[]
  }
}
interface Period { preset: PeriodPreset; start: string | null; end: string | null; label: string }

export function CapitalAccountsView() {
  const lpPortalEnabled = useLpPortalEnabled()
  const isAdmin = useIsAdmin()
  const canReadGpEconomics = useCanRead('gp_economics')
  const canWriteLpCapital = useCanWrite('lp_capital')
  const currency = useCurrency()
  const fmt = (v: number) => formatCurrencyPrice(v, currency)
  const lf = useLedgerFetch()
  const { group: fundName } = useVehicle()
  const fundSeg = useFundSeg()

  const [rows, setRows] = useState<Row[]>([])
  const [calls, setCalls] = useState<CallRow[]>([])
  const [dists, setDists] = useState<DistRow[]>([])
  const [period, setPeriod] = useState<Period | null>(null)
  const [loading, setLoading] = useState(true)
  // Which producer this vehicle's capital comes from. Null until the first load — the
  // mode-specific parts of the page stay hidden rather than flashing the wrong ones.
  // Capital stranded on the pooled account. Reported by the API because it's the one thing
  // that makes every number on this page a lie while looking like a fund with no capital.
  const [stranded, setStranded] = useState<{ stranded: boolean; message: string | null; taggedPostings: number; pooledPostings: number } | null>(null)
  const [fixing, setFixing] = useState(false)
  const [fixMsg, setFixMsg] = useState<string | null>(null)

  const [preset, setPreset] = useState<PeriodPreset>('itd')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [asOf, setAsOf] = useState('') // report/period-end date; '' = Latest (today)
  const [search, setSearch] = useState('')

  const [err, setErr] = useState<string | null>(null)

  const [publishing, setPublishing] = useState(false)
  const [publishResult, setPublishResult] = useState<{ count: number; errors: string[] } | null>(null)
  // Share-with-LPs dialog: which LPs' statements to publish to the portal.
  const [showShare, setShowShare] = useState(false)
  // Which issued call is open in the capital-activity review (components/accounting/call-activity.tsx).
  const [reviewing, setReviewing] = useState<string | null>(null)
  const [shareSel, setShareSel] = useState<Set<string>>(new Set())
  // The basis every statement in the publish is on; '' = the vehicle's default (fair value unless set).
  const [shareBasis, setShareBasis] = useState<StatementBasis | ''>('')

  // Issue-a-call (folded in from the old Capital calls page). /start links here with
  // `?action=call|distribution` to arrive with the panel already open on that direction — a
  // shortcut that lands on a closed panel is only half a shortcut. Read once, at mount.
  const requested = capitalActionFromParam(useSearchParams().get('action'))
  const [showCall, setShowCall] = useState(requested != null)
  // The panel does BOTH directions. A call and a distribution take the same inputs — date,
  // description, an amount per partner — and differ only in the pro-rata basis and which
  // obligation they create, so one panel is honest rather than two near-identical ones.
  const [kind, setKind] = useState<'call' | 'distribution'>(requested ?? 'call')
  const isDist = kind === 'distribution'
  const [mode, setMode] = useState<'fund_wide' | 'per_lp'>('fund_wide')
  const [callDate, setCallDate] = useState('')
  const [description, setDescription] = useState('')
  const [callTotal, setCallTotal] = useState('')
  // A call is often set as a share of commitments ("call 10%") rather than an amount. The percentage
  // is turned into the amount it means — that share of total commitments — and split the same way.
  const [callBasis, setCallBasis] = useState<'amount' | 'percent'>('amount')
  // A call or distribution pasted from a spreadsheet: each partner's amount, and what they have
  // already paid (or been paid). The sheet fills the lines below for review; the payments are
  // posted after the call is issued (lib/accounting/register-import.ts).
  const [sheetOpen, setSheetOpen] = useState(false)
  const [sheetText, setSheetText] = useState('')
  const [sheetNote, setSheetNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [payments, setPayments] = useState<RegisterPayment[]>([])
  // Other amounts on the call (charges a partner owes) or taken from the distribution (fees,
  // withholding, an unpaid call netted off). Each books to an account from this entity's chart.
  const [extras, setExtras] = useState<{ lpEntityId: string; description: string; accountId: string; amount: string }[]>([])
  const [chart, setChart] = useState<{ id: string; code: string; name: string; type: string; lp_entity_id: string | null }[]>([])
  useEffect(() => {
    if (!showCall) return
    lf('/api/accounting/chart').then(r => (r.ok ? r.json() : [])).then(d => setChart(Array.isArray(d) ? d : [])).catch(() => setChart([]))
  }, [showCall, lf])
  // Charges are income (late interest), a reimbursed expense or a liability; a deduction may also
  // net an unpaid call (1300). Never a partner's own capital account, and never the account the
  // register itself settles against (1300 for a charge, 2300 for a deduction).
  const extraAccounts = chart.filter(a => !a.lp_entity_id
    && ['income', 'expense', 'liability', 'asset'].includes(a.type)
    && (a.type !== 'asset' || (isDist && a.code === '1300'))
    && a.code !== (isDist ? '2300' : '1300'))
  const extrasFor = (lp: string) => extras.filter(x => x.lpEntityId === lp).reduce((s, x) => s + (Number(x.amount) || 0), 0)
  // Calls only: a notice is a demand with a deadline, and the deadline is recorded at issue.
  const [dueDate, setDueDate] = useState('')
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  // Distributions only. The split runs THROUGH THE WATERFALL when the vehicle has carry terms:
  // the preview carries the LP lines, the GP's carry lines and the tier breakdown. Editing any
  // amount after a preview makes the declaration 'manual' — the tiers no longer describe it.
  const [splitMethod, setSplitMethod] = useState<'waterfall' | 'pro_rata'>('waterfall')
  const [preview, setPreview] = useState<DistPreview | null>(null)
  const [carryAmounts, setCarryAmounts] = useState<Record<string, string>>({})
  const [edited, setEdited] = useState(false)
  const [issuing, setIssuing] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const loadVersion = useRef(0)
  const [distsLoading, setDistsLoading] = useState(false)
  const load = useCallback(() => {
    const version = ++loadVersion.current
    setLoading(true)
    setErr(null)
    setDists([])
    setDistsLoading(true)
    const qs = new URLSearchParams()
    if (preset === 'custom') {
      if (start) qs.set('start', start)
      if (end) qs.set('end', end)
      qs.set('preset', 'custom')
    } else {
      qs.set('preset', preset)
      if (asOf) qs.set('asOf', asOf)
    }
    lf(`/api/accounting/capital-accounts?${qs}`)
      .then(async r => { const data = await r.json(); if (!r.ok) throw new Error(data.error ?? 'Could not load capital accounts'); return data })
      .then(d => {
        if (version !== loadVersion.current) return
        setRows(d.rows ?? []); setPeriod(d.period ?? null)
        setCalls(d.calls ?? []); setStranded(d.stranded ?? null)
      })
      .catch(() => { if (version === loadVersion.current) setErr('Could not load capital records') })
      .finally(() => { if (version === loadVersion.current) setLoading(false) })
    lf('/api/accounting/distributions')
      .then(async r => { if (!r.ok) throw new Error('distributions'); return r.json() })
      .then(d => { if (version === loadVersion.current) setDists(Array.isArray(d) ? d : []) })
      .catch(() => { if (version === loadVersion.current) setErr('Could not load distributions') })
      .finally(() => { if (version === loadVersion.current) setDistsLoading(false) })
  }, [lf, preset, start, end, asOf])
  useEffect(() => { load(); return () => { loadVersion.current++ } }, [load])

  // Open the share dialog with every LP selected by default.
  function openShare() {
    setShareSel(new Set(rows.map(r => r.lpEntityId)))
    setPublishResult(null); setErr(null)
    setShowShare(true)
  }

  async function publishStatements() {
    if (!period) return
    setPublishing(true); setErr(null); setPublishResult(null)
    const periodBody = period.preset === 'custom' ? { start: period.start, end: period.end } : { preset: period.preset }
    const res = await lf('/api/accounting/lp-statement/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...periodBody, lpEntityIds: Array.from(shareSel), ...(shareBasis ? { basis: shareBasis } : {}) }),
    })
    const data = await res.json()
    setPublishing(false)
    if (!res.ok) { setErr(data.error ?? 'Could not publish statements'); return }
    setPublishResult({ count: data.count ?? 0, errors: data.errors ?? [] })
  }

  const enteredTotal = rows.reduce((s, r) => s + (Number(amounts[r.lpEntityId]) || 0), 0)
  const enteredCarry = Object.values(carryAmounts).reduce((s, v) => s + (Number(v) || 0), 0)
  const carryRecipients = preview?.carryLines.map(l => l.lpEntityId) ?? []

  const totalCommitment = rows.reduce((s, r) => s + (Number(r.commitment) || 0), 0)
  const percentAmount = (pct: number) => Math.round(totalCommitment * pct) / 100

  async function splitProRata() {
    const entered = Number(callTotal)
    const byPercent = !isDist && callBasis === 'percent'
    if (byPercent && (!Number.isFinite(entered) || entered <= 0 || entered > 100)) { setMsg({ ok: false, text: 'Enter a percentage between 0 and 100' }); return }
    const t = byPercent ? percentAmount(entered) : entered
    if (!Number.isFinite(t) || t <= 0) { setMsg({ ok: false, text: byPercent ? 'No commitments to take a percentage of' : 'Enter a positive total to split' }); return }
    const res = await lf(isDist ? '/api/accounting/distributions' : '/api/accounting/capital-calls', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isDist
        ? { action: 'preview', total: t, asOf: callDate || undefined, method: splitMethod }
        : { action: 'preview', total: t }),
    })
    const data = await res.json()
    if (!res.ok) { setMsg({ ok: false, text: data.error ?? 'Could not split' }); return }
    const next: Record<string, string> = {}
    for (const l of (data.lines ?? [])) next[l.lpEntityId] = String(l.amount)
    setAmounts(next); setMsg(null)
    if (isDist) {
      const carry: Record<string, string> = {}
      for (const l of (data.carryLines ?? [])) carry[l.lpEntityId] = String(l.amount)
      setCarryAmounts(carry); setPreview(data as DistPreview); setEdited(false)
    }
  }

  function editAmount(lpEntityId: string, value: string) {
    setAmounts(a => ({ ...a, [lpEntityId]: value }))
    if (isDist) setEdited(true)
  }

  function readSheet() {
    const parsed = parseRegisterSheet(sheetText, rows.map(r => ({ lpEntityId: r.lpEntityId, name: r.name })))
    if (parsed.error) { setSheetNote({ ok: false, text: parsed.error }); return }
    if (parsed.lines.length === 0) { setSheetNote({ ok: false, text: 'No rows matched a partner in this entity.' }); return }
    setAmounts(Object.fromEntries(parsed.lines.map(l => [l.lpEntityId, String(l.amount)])))
    // Prepaid (Carta's "Prepaid Contributions Applied"): what the books hold as an advance is applied
    // by the call itself; any prepaid the books don't know about is recorded as received on the call.
    const advanceOf = new Map(rows.map(r => [r.lpEntityId, r.advance ?? 0]))
    const prepaidOffBooks = (l: (typeof parsed.lines)[number]) => Math.max(0, l.prepaid - (advanceOf.get(l.lpEntityId) ?? 0))
    setPayments(parsed.lines
      .map(l => ({ lpEntityId: l.lpEntityId, amount: Math.round((l.paid + prepaidOffBooks(l)) * 100) / 100, date: l.paidOn }))
      .filter(p => p.amount > 0))
    if (isDist) { setPreview(null); setEdited(true) }
    const paidCount = parsed.lines.filter(l => l.paid > 0).length
    const prepaidLines = parsed.lines.filter(l => l.prepaid > 0)
    const prepaidOnBooks = prepaidLines.filter(l => prepaidOffBooks(l) === 0).length
    // Carta's "Outstanding Balances Applied" is what earlier calls still have unpaid. Ours comes from
    // the books; say so when they disagree rather than book a second receivable.
    const earlierOff = parsed.lines.filter(l => Math.abs(l.outstandingApplied - (rows.find(r => r.lpEntityId === l.lpEntityId)?.receivable ?? 0)) > 0.5 && l.outstandingApplied > 0)
    setSheetNote({
      ok: parsed.unmatched.length === 0 && earlierOff.length === 0,
      text: `Read ${parsed.lines.length} partner${parsed.lines.length === 1 ? '' : 's'}${paidCount ? `; ${paidCount} with ${isDist ? 'payments made' : 'payments received'}, recorded when you ${isDist ? 'declare' : 'issue'}` : ''}.`
        + (prepaidLines.length ? ` ${prepaidLines.length} prepaid: ${prepaidOnBooks} from advances on the books, ${prepaidLines.length - prepaidOnBooks} recorded as received on the call date.` : '')
        + (earlierOff.length ? ` Earlier unpaid balances differ from the books for ${earlierOff.map(l => l.name).join(', ')} — the books' figure is what the call shows.` : '')
        + (parsed.unmatched.length ? ` Not matched to a partner: ${parsed.unmatched.join(', ')}.` : ''),
    })
  }

  const operationNonce = useRef<string | null>(null)
  async function issue() {
    operationNonce.current ??= crypto.randomUUID()
    setMsg(null)
    const lines = rows
      .map(r => ({ lpEntityId: r.lpEntityId, amount: Number(amounts[r.lpEntityId]) || 0 }))
      .filter(l => l.amount > 0)
    if (lines.length === 0) { setMsg({ ok: false, text: 'Enter at least one LP amount' }); return }
    if (!callDate) { setMsg({ ok: false, text: isDist ? 'Pick a distribution date' : 'Pick a call date' }); return }
    setIssuing(true)
    // A previewed, untouched split is declared as what it is — waterfall or pro-rata, with the
    // tiers and the character the waterfall suggested. Anything edited is declared as manual.
    const fromPreview = isDist && preview && !edited
    const carryLines = carryRecipients
      .map(id => ({ lpEntityId: id, amount: Number(carryAmounts[id]) || 0 }))
      .filter(l => l.amount > 0)
    const extraLines = extras
      .map(x => ({ lpEntityId: x.lpEntityId, accountId: x.accountId, description: x.description.trim(), amount: Number(x.amount) || 0 }))
      .filter(x => x.amount > 0)
    if (extraLines.some(x => !x.accountId)) { setMsg({ ok: false, text: `Choose an account for each ${isDist ? 'deduction' : 'charge'}` }); return }
    // Only payments for partners still on the register, never more than their line.
    const paidNow = payments
      .filter(p => lines.some(l => l.lpEntityId === p.lpEntityId))
      .map(p => ({ ...p, amount: Math.min(p.amount, lines.find(l => l.lpEntityId === p.lpEntityId)!.amount) }))
    const res = await lf(isDist ? '/api/accounting/distributions' : '/api/accounting/capital-calls', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: isDist
        ? JSON.stringify({
            action: 'declare', requestKey: operationNonce.current, distributionDate: callDate, description: description || null, lines, carryLines,
            splitMethod: fromPreview ? preview.method : 'manual',
            tiers: fromPreview && preview.method === 'waterfall' ? preview.tiers : null,
            lineBreakdown: fromPreview && preview.method === 'waterfall' ? (preview.lineBreakdown ?? null) : null,
            character: fromPreview && preview.method === 'waterfall' ? preview.suggestedCharacter : undefined,
            ...(paidNow.length ? { payments: paidNow } : {}),
            ...(extraLines.length ? { deductions: extraLines } : {}),
          })
        : JSON.stringify({ action: 'issue', requestKey: operationNonce.current, callDate, dueDate: dueDate || null, description: description || null, scope: mode, lines, ...(paidNow.length ? { payments: paidNow } : {}), ...(extraLines.length ? { charges: extraLines } : {}) }),
    })
    const data = await res.json()
    setIssuing(false)
    if (!res.ok) { setMsg({ ok: false, text: data.error ?? (isDist ? 'Could not declare distribution' : 'Could not issue call') }); return }
    const appliedTotal = Object.values((data.advancesApplied ?? {}) as Record<string, number>).reduce((s, v) => s + v, 0)
    const extraText = [
      data.chargesError ? ` Charges not recorded: ${data.chargesError}` : data.chargesPosted ? ` ${data.chargesPosted} charge${data.chargesPosted === 1 ? '' : 's'} added.` : '',
      data.deductionsError ? ` Deductions not recorded: ${data.deductionsError}` : data.deductionsPosted ? ` ${data.deductionsPosted} deduction${data.deductionsPosted === 1 ? '' : 's'} taken.` : '',
      data.advancesError ? ` Advances not applied: ${data.advancesError}` : appliedTotal > 0 ? ` ${fmt(appliedTotal)} met from amounts received in advance.` : '',
    ].join('')
    const paidText = extraText + (data.paymentsError
      ? ` The payments from the sheet were not recorded: ${data.paymentsError}`
      : data.paymentsPosted ? ` ${data.paymentsPosted} payment${data.paymentsPosted === 1 ? '' : 's'} from the sheet recorded.` : '')
    setMsg({ ok: !data.paymentsError && !data.chargesError && !data.deductionsError && !data.advancesError, text: (isDist
      ? 'Distribution declared. Record or match the payment as it arrives.'
      : 'Call issued.') + paidText })
    operationNonce.current = null
    setAmounts({}); setCarryAmounts({}); setPreview(null); setEdited(false); setCallTotal(''); setDescription('')
    setPayments([]); setSheetText(''); setSheetNote(null); setSheetOpen(false); setExtras([])
    load()
  }

  // Repair from here: this page is where pooled capital that never reached a partner shows.
  async function attributeNow() {
    if (!window.confirm('Create each partner\u2019s capital account and move the pooled LP capital onto it? Balance-sheet neutral; postings in a closed period are skipped.')) return
    setFixing(true); setFixMsg(null)
    try {
      const res = await lf('/api/accounting/attribute-lp-capital', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setFixMsg(d.error ?? 'Attribution failed'); return }
      setFixMsg(`Created ${d.accountsCreated} accounts, attributed ${d.moved} postings.`
        + (d.untagged ? ` ${d.untagged} carry no LP and need splitting by hand.` : '')
        + (d.closedSkipped ? ` ${d.closedSkipped} skipped \u2014 reopen those periods to include them.` : ''))
      load()
    } finally {
      setFixing(false)
    }
  }

  // The one word a call or distribution card leads with. Derived at read time from the ledger
  // (lib/accounting/settlement.ts), so it is never stale and never needs a button to advance it.
  function StatusBadge({ r, verb }: { r: RegisterStatus; verb: 'funded' | 'paid' }) {
    const label = r.settlementReview ? 'Review payments' : r.status === 'settled' ? (verb === 'funded' ? 'Funded' : 'Paid')
      : r.status === 'partial' ? (verb === 'funded' ? 'Partly funded' : 'Partly paid')
      : r.overdue ? 'Overdue' : 'Open'
    // Tone follows the label: a part-paid call says "Partly funded" even when it is past due, so it
    // reads as a warning, not the red reserved for "Overdue" with nothing in.
    const tone = r.settlementReview ? 'bg-warning text-warning-foreground' : r.status === 'settled' ? 'bg-success text-success-foreground'
      : r.status === 'partial' ? 'bg-warning text-warning-foreground'
      : r.overdue ? 'bg-destructive text-destructive-foreground' : 'bg-muted text-muted-foreground'
    return <span className={`inline-flex items-center rounded-sm px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>{label}</span>
  }
  // What else is on the line, before how it stands: charges added, an advance applied, deductions taken.
  const lineExtras = (l: CallLine) => [
    ...(l.charges ?? []).map(c => `+ ${fmt(c.amount)} ${c.description}`),
    ...((l.advanceApplied ?? 0) > 0.004 ? [`${fmt(l.advanceApplied ?? 0)} met from advance`] : []),
    ...(l.deductions ?? []).map(d => `− ${fmt(d.amount)} ${d.description}`),
  ].join('; ')
  const lineNote = (l: CallLine, verb: 'funded' | 'paid') => [lineExtras(l), baseNote(l, verb)].filter(Boolean).join('; ') || null
  const baseNote = (l: CallLine, verb: 'funded' | 'paid') =>
    l.settlementReview ? l.settlementReview
    : l.status === 'settled' ? `${verb}${l.settledOn ? ` ${l.settledOn}` : ''}`
    : l.status === 'partial' ? `${fmt(l.settled)} ${verb}, ${fmt(l.outstanding)} outstanding`
    : l.ack ? `LP says wired${l.ack.wiredOn ? ` ${l.ack.wiredOn}` : ''}${l.ack.reference ? `, ref ${l.ack.reference}` : ''}`
    : null

  return (
    <div className="space-y-3">
      {stranded?.stranded && (
        <div className="rounded-lg border border-warning bg-warning-subtle px-3 py-2.5 text-sm">
          <p className="font-medium">LP capital is not attributed to partner accounts</p>
          <p className="mt-0.5 text-muted-foreground">{stranded.message}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={attributeNow} disabled={fixing}>
              {fixing && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Attribute now
            </Button>
            {fixMsg && <span className="text-xs text-muted-foreground">{fixMsg}</span>}
          </div>
        </div>
      )}

      {/* Shared actions and statement-period controls. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative max-w-xs w-full sm:w-56">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <input
            type="text" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search LPs…"
            className="w-full pl-8 pr-8 py-1.5 text-sm border rounded-md bg-background focus:outline-none focus:ring-1 focus:ring-ring"
          />
          {search && (
            <button onClick={() => setSearch('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {(
          <>
            <Button size="sm" variant="outline" className="hidden text-muted-foreground sm:inline-flex" onClick={() => { setKind('call'); setShowCall(v => !(v && !isDist)) }} disabled={rows.length === 0}>
              <Landmark className="h-4 w-4 mr-1" />Issue a capital call
            </Button>
            <Button size="sm" variant="outline" className="hidden text-muted-foreground sm:inline-flex" onClick={() => { setKind('distribution'); setShowCall(v => !(v && isDist)) }} disabled={rows.length === 0}>
              <Landmark className="h-4 w-4 mr-1" />Declare a distribution
            </Button>
          </>
        )}
        {/* Same "Share with LPs" action as the LPs report page: pick which LPs, publish to the
            portal, no email. Only offered when the portal is on — publishing statements nobody
            can open is a no-op that looks like success. */}
        {lpPortalEnabled && (
          <Button size="sm" variant="outline" className="text-muted-foreground" onClick={openShare} disabled={rows.length === 0}>
            <Share2 className="h-4 w-4 mr-1" />
            Share with LPs
          </Button>
        )}
        {err && !showShare && <span className="text-sm text-warning">{err}</span>}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* "As of" report date + Latest — same control and placement as /lps. The preset
              chooses the window ENDING at this date; custom mode uses its own from/to instead. */}
          <PeriodPicker
            preset={preset} onPreset={setPreset}
            start={start} end={end} onStart={setStart} onEnd={setEnd}
            asOf={asOf} onAsOf={setAsOf}
            allowAsOf
            title={period && period.preset !== 'itd' && period.start ? `Beginning capital is the balance carried in before ${period.start}` : 'All activity since inception'}
          />
        </div>
      </div>

      {/* Share statements with LPs — the same pick-then-publish, no-email flow as the LPs report
          page. Each selected LP's statement is generated and published to their portal. */}
      <Dialog open={showShare} onOpenChange={o => { if (!o) setShowShare(false) }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Share statements with LPs</DialogTitle>
            <DialogDescription>
              Publish each selected LP&rsquo;s capital-account statement for {period?.label ?? 'this period'} to their
              portal. No email is sent — LPs see it when they sign in.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 min-w-0">
            {/* Fair value is the books as they stand; cost leaves out unrealized marks; contributions
                and income only leaves out every gain and loss. Each statement prints its basis. */}
            <label className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              Basis
              <select
                value={shareBasis}
                onChange={e => setShareBasis(e.target.value as StatementBasis | '')}
                aria-label="Statement basis"
                className="h-8 px-2 rounded-md border border-input bg-background text-xs text-foreground"
              >
                <option value="">Vehicle default</option>
                {STATEMENT_BASES.map(b => <option key={b} value={b}>{BASIS_LABELS[b]}</option>)}
              </select>
            </label>
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">{shareSel.size} of {rows.length} selected</span>
              <button
                onClick={() => setShareSel(shareSel.size === rows.length ? new Set() : new Set(rows.map(r => r.lpEntityId)))}
                className="text-[11px] text-primary hover:underline"
              >
                {shareSel.size === rows.length ? 'Deselect all' : 'Select all'}
              </button>
            </div>
            <div className="rounded-md border divide-y max-h-[45vh] overflow-y-auto min-w-0">
              {rows.map(r => (
                <label key={r.lpEntityId} className="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-muted/30 min-w-0">
                  <input
                    type="checkbox"
                    checked={shareSel.has(r.lpEntityId)}
                    onChange={() => setShareSel(prev => { const n = new Set(prev); n.has(r.lpEntityId) ? n.delete(r.lpEntityId) : n.add(r.lpEntityId); return n })}
                    className="h-3.5 w-3.5 shrink-0"
                  />
                  <span className="flex-1 min-w-0 truncate">{r.name}</span>
                </label>
              ))}
            </div>

            {err && <p className="text-sm text-warning">{err}</p>}
            {publishResult && (
              <div className="rounded-md border p-2.5 text-sm space-y-1">
                <p className="flex items-center gap-1.5 text-success">
                  <Check className="h-4 w-4" />
                  Published {publishResult.count} statement{publishResult.count === 1 ? '' : 's'} for {period?.label} to the LP portal.
                </p>
                {publishResult.errors.map((e, i) => <p key={i} className="text-sm text-warning">{e}</p>)}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setShowShare(false)}>Close</Button>
            <Button size="sm" onClick={publishStatements} disabled={publishing || shareSel.size === 0}>
              {publishing && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Publish {shareSel.size > 0 ? `${shareSel.size} ` : ''}statement{shareSel.size === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Issue a call — folded in from the old Capital calls page. */}
      {showCall && rows.length > 0 && (
        <div className="border rounded-card p-4 space-y-3">
          <p className="text-sm font-medium">{isDist ? 'Declare a distribution' : 'Issue a capital call'}</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted-foreground">Date
              <input type="date" value={callDate} onChange={e => setCallDate(e.target.value)} className="block mt-1 border border-input rounded px-2 py-1.5 text-sm bg-transparent" />
            </label>
            {!isDist && (
              <label className="text-xs text-muted-foreground">Due
                <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className="block mt-1 border border-input rounded px-2 py-1.5 text-sm bg-transparent" />
              </label>
            )}
            <label className="text-xs text-muted-foreground flex-1 min-w-[180px]">Description
              <input value={description} onChange={e => setDescription(e.target.value)} placeholder={isDist ? "e.g. Q3 2026 distribution — Acme exit" : "e.g. Call #3 — new investment"} className="block mt-1 w-full border border-input rounded px-2 py-1.5 text-sm bg-transparent" />
            </label>
            {/* Scope is a CALL concept — it records whether the call went to the whole fund or
                to named partners. A distribution has no such register, so it isn't offered. */}
            {!isDist && <div className="text-xs text-muted-foreground">
              <span className="block mb-1">Type</span>
              <div className="inline-flex rounded border border-input overflow-hidden">
                <button type="button" onClick={() => setMode('fund_wide')} className={`px-2.5 py-1.5 text-xs ${mode === 'fund_wide' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>Fund-wide</button>
                <button type="button" onClick={() => setMode('per_lp')} className={`px-2.5 py-1.5 text-xs border-l border-input ${mode === 'per_lp' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>Per-LP</button>
              </div>
            </div>}
          </div>

          <div className="space-y-2">
            <button type="button" onClick={() => setSheetOpen(o => !o)} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
              {sheetOpen ? 'Hide spreadsheet' : 'Paste from a spreadsheet'}
            </button>
            {sheetOpen && (
              <div className="space-y-2 rounded-card border p-3">
                <p className="text-xs text-muted-foreground">
                  Paste rows with a header: a partner column, an amount column ({isDist ? '“Distribution” or “Amount”' : '“Called” or “Amount”'}), and optionally
                  {isDist ? ' “Paid” and “Paid on”' : ' “Paid” (or “Funded”) and “Paid on”'}. Partners are matched by name; the lines below fill in for you to check, and
                  anything already paid is recorded when you {isDist ? 'declare' : 'issue'}.
                </p>
                <textarea
                  value={sheetText}
                  onChange={e => setSheetText(e.target.value)}
                  rows={6}
                  placeholder={isDist ? 'Partner\tDistribution\tPaid\tPaid on' : 'Partner\tCalled\tPaid\tPaid on'}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm tabular-nums"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" onClick={readSheet} disabled={!sheetText.trim()}>Read sheet</Button>
                  {/* Or the file itself — a Carta capital-activity export reads as is. */}
                  <label className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground cursor-pointer">
                    Upload .xlsx or .csv
                    <input type="file" accept=".xlsx,.xls,.csv,.tsv" className="sr-only" onChange={async e => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (!file) return
                      try {
                        const XLSX = await import('xlsx')
                        const wb = XLSX.read(await file.arrayBuffer())
                        setSheetText(XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]], { FS: '\t' }))
                        setSheetNote({ ok: true, text: `Loaded ${file.name}. Read sheet to fill the lines.` })
                      } catch {
                        setSheetNote({ ok: false, text: `Could not read ${file.name}.` })
                      }
                    }} />
                  </label>
                  {!isDist && (
                    <a href="/templates/capital-call-register.csv" download className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
                      Download a template
                    </a>
                  )}
                  {sheetNote &&<span className={`text-sm ${sheetNote.ok ? 'text-muted-foreground' : 'text-warning'}`}>{sheetNote.text}</span>}
                </div>
              </div>
            )}
          </div>

          {(isDist || mode === 'fund_wide') && (
            <div className="flex items-end gap-2">
              {!isDist && (
                <div className="text-xs text-muted-foreground">
                  <span className="block mb-1">Call by</span>
                  <div className="inline-flex rounded border border-input overflow-hidden">
                    <button type="button" aria-pressed={callBasis === 'amount'} onClick={() => setCallBasis('amount')} className={`px-2.5 py-1.5 text-xs ${callBasis === 'amount' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>Amount</button>
                    <button type="button" aria-pressed={callBasis === 'percent'} onClick={() => setCallBasis('percent')} className={`px-2.5 py-1.5 text-xs border-l border-input ${callBasis === 'percent' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>% of commitments</button>
                  </div>
                </div>
              )}
              <label className="text-xs text-muted-foreground">{isDist ? 'Total to distribute' : callBasis === 'percent' ? 'Percent of commitments' : 'Total to call'}
                <input value={callTotal} onChange={e => setCallTotal(e.target.value)} inputMode="decimal" placeholder={!isDist && callBasis === 'percent' ? '10' : '0.00'} className="block mt-1 border border-input rounded px-2 py-1.5 text-sm tabular-nums bg-transparent w-40" />
                {!isDist && callBasis === 'percent' && Number(callTotal) > 0 && (
                  <span className="block mt-1 tabular-nums">= {fmt(percentAmount(Number(callTotal)))} of {fmt(totalCommitment)}</span>
                )}
              </label>
              {isDist && (
                <div className="text-xs text-muted-foreground">
                  <span className="block mb-1">Split</span>
                  <div className="inline-flex rounded border border-input overflow-hidden">
                    <button type="button" onClick={() => setSplitMethod('waterfall')} className={`px-2.5 py-1.5 text-xs ${splitMethod === 'waterfall' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>Waterfall</button>
                    <button type="button" onClick={() => setSplitMethod('pro_rata')} className={`px-2.5 py-1.5 text-xs border-l border-input ${splitMethod === 'pro_rata' ? 'bg-accent text-foreground' : 'text-muted-foreground'}`}>Pro-rata</button>
                  </div>
                </div>
              )}
              <Button size="sm" variant="outline" onClick={splitProRata}>{isDist ? 'Split' : 'Split pro-rata'}</Button>
              <span className="text-xs text-muted-foreground pb-2">
                {isDist
                  ? (splitMethod === 'waterfall'
                      ? 'Runs the vehicle\u2019s waterfall: capital back to LPs, then the hurdle, then carry \u2014 edit any row below.'
                      : 'Fills each partner by capital balance, no carry \u2014 edit any row below.')
                  : 'Fills each LP by commitment \u2014 edit any row below.'}
              </span>
            </div>
          )}

          {/* What the waterfall did with the total. Shown for the split it produced; once a row
              is edited the tiers no longer describe the lines, and the declaration goes out as
              manual, so the box says so rather than keep asserting numbers that are now false. */}
          {isDist && preview && preview.method === 'waterfall' && (
            <div className={`rounded-lg border px-3 py-2.5 text-xs ${edited ? 'opacity-60' : ''}`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium text-sm">Waterfall</span>
                <span className="text-muted-foreground">{preview.terms.kind} · {(preview.terms.carryRate * 100).toFixed(0)}% carry{preview.terms.prefRate > 0 ? ` · ${(preview.terms.prefRate * 100).toFixed(0)}% pref` : ''}{preview.terms.recipients.length ? ` · to ${preview.terms.recipients.join(', ')}` : ''}</span>
                {edited && <span className="text-warning">Edited &mdash; will be declared as a manual split.</span>}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-0.5 text-muted-foreground">
                <span>Return of capital <span className="tabular-nums text-foreground">{fmt(preview.tiers.returnOfCapital)}</span></span>
                {preview.tiers.preferred > 0 && <span>Preferred return <span className="tabular-nums text-foreground">{fmt(preview.tiers.preferred)}</span></span>}
                {preview.tiers.catchUp > 0 && <span>GP catch-up <span className="tabular-nums text-foreground">{fmt(preview.tiers.catchUp)}</span></span>}
                <span>Profit to LPs <span className="tabular-nums text-foreground">{fmt(preview.tiers.profitToLP)}</span></span>
                <span>Carry <span className="tabular-nums text-foreground">{fmt(preview.tiers.carry)}</span></span>
              </div>
              {preview.warnings.map((w, i) => <p key={i} className="mt-1 text-sm text-warning">{w}</p>)}
            </div>
          )}
          {isDist && preview && preview.method !== 'waterfall' && preview.warnings.length > 0 && !preview.checks && (
            <div className="rounded-lg border px-3 py-2 text-sm text-warning">{preview.warnings.map((w, i) => <p key={i}>{w}</p>)}</div>
          )}
          {/* The checks before declaring: does the split tie, which terms it ran on, is there the
              cash for it. They describe the split as previewed; edited rows are the declarer's own. */}
          {isDist && preview?.checks && (
            <div className={`rounded-lg border px-3 py-2.5 text-xs space-y-1 ${edited ? 'opacity-60' : ''}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-sm">Checks</span>
                {!edited && Number(callTotal) > 0 && (
                  <DistributionWorkbookLink total={Number(callTotal)} asOf={callDate || new Date().toISOString().slice(0, 10)} method={preview.method === 'pro_rata' ? 'pro_rata' : 'waterfall'} description={description || null} />
                )}
              </div>
              {preview.checks.flags.length === 0 && preview.checks.missing.length === 0 && <p className="text-muted-foreground">Nothing to flag: the split ties and the cash covers it.</p>}
              {preview.checks.flags.filter(f => f.severity === 'blocker').map((f, i) => <p key={`b${i}`} className="text-sm text-destructive">{f.message}</p>)}
              {preview.checks.missing.map((m, i) => <p key={`m${i}`} className="text-sm text-warning">{m.label}: {m.why}</p>)}
              {preview.checks.flags.filter(f => f.severity === 'warning' && (f.code !== 'waterfall_warning' || preview.method !== 'waterfall')).map((f, i) => <p key={`w${i}`} className="text-sm text-warning">{f.message}</p>)}
            </div>
          )}

          <div className="border rounded-lg overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">Partner</th>
                  <th className="text-right px-3 py-2 font-medium">Commitment</th>
                  <th className="text-right px-3 py-2 font-medium">{isDist ? 'Capital balance' : 'Unfunded'}</th>
                  {!isDist && <th className="text-right px-3 py-2 font-medium" title="Called earlier and not yet paid">Unpaid before</th>}
                  {!isDist && <th className="text-right px-3 py-2 font-medium" title="Sent before it was called; applied to this call first">Advance</th>}
                  <th className="text-right px-3 py-2 font-medium">{isDist ? 'Distribution' : 'Call amount'}</th>
                  <th className="text-right px-3 py-2 font-medium">{isDist ? 'Deductions' : 'Charges'}</th>
                  <th className="text-right px-3 py-2 font-medium">{isDist ? 'Net paid' : 'Due now'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.lpEntityId} className="border-b last:border-b-0">
                    <td className="px-3 py-2 max-w-[200px]"><div className="truncate" title={r.name}>{r.name}</div></td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmt(r.commitment)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{fmt(isDist ? r.ending : r.outstanding)}</td>
                    {!isDist && <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{(r.receivable ?? 0) > 0.004 ? fmt(r.receivable) : '—'}</td>}
                    {!isDist && <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{(r.advance ?? 0) > 0.004 ? fmt(r.advance ?? 0) : '—'}</td>}
                    <td className="px-3 py-2 text-right">
                      <input
                        value={amounts[r.lpEntityId] ?? ''}
                        onChange={e => editAmount(r.lpEntityId, e.target.value)}
                        inputMode="decimal"
                        placeholder="0.00"
                        className="border border-input rounded px-2 py-1 text-sm tabular-nums bg-transparent w-32 text-right"
                      />
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">{extrasFor(r.lpEntityId) > 0 ? fmt(extrasFor(r.lpEntityId)) : '—'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{(() => {
                      const amount = Number(amounts[r.lpEntityId]) || 0
                      if (isDist) return amount > 0 ? fmt(Math.max(0, amount - extrasFor(r.lpEntityId))) : '—'
                      const applied = Math.min(amount, r.advance ?? 0)
                      const due = Math.max(0, (r.receivable ?? 0) + amount + extrasFor(r.lpEntityId) - applied)
                      return due > 0.004 ? fmt(due) : '—'
                    })()}</td>
                  </tr>
                ))}
              </tbody>
              {isDist && carryRecipients.length > 0 && (
                <tbody className="border-t">
                  {carryRecipients.map(id => (
                    <tr key={`carry-${id}`} className="border-b last:border-b-0 bg-muted/20">
                      <td className="px-3 py-2 max-w-[200px]"><div className="truncate" title={preview?.names[id] ?? id}>{preview?.names[id] ?? id} <span className="text-xs text-muted-foreground">&middot; carried interest</span></div></td>
                      <td className="px-3 py-2" colSpan={2} />
                      <td className="px-3 py-2 text-right">
                        <input
                          value={carryAmounts[id] ?? ''}
                          onChange={e => { setCarryAmounts(a => ({ ...a, [id]: e.target.value })); setEdited(true) }}
                          inputMode="decimal"
                          placeholder="0.00"
                          className="border border-input rounded px-2 py-1 text-sm tabular-nums bg-transparent w-32 text-right"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              )}
              <tfoot>
                <tr className="border-t bg-muted/30 font-semibold">
                  <td className="px-3 py-2" colSpan={isDist ? 3 : 5}>{isDist ? 'Distribution total' : 'Call total'}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmt(enteredTotal + (isDist ? enteredCarry : 0))}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{extras.length ? fmt(extras.reduce((s, x) => s + (Number(x.amount) || 0), 0)) : '—'}</td>
                  <td className="px-3 py-2" />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Charges collected with the call, or deductions from the distribution. */}
          <div className="space-y-2">
            {extras.map((x, i) => {
              const set = (patch: Partial<typeof x>) => setExtras(list => list.map((y, j) => (j === i ? { ...y, ...patch } : y)))
              return (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select value={x.lpEntityId} onChange={e => set({ lpEntityId: e.target.value })} aria-label="Partner" className="h-8 rounded border border-input bg-transparent px-2 text-sm">
                    {rows.map(r => <option key={r.lpEntityId} value={r.lpEntityId}>{r.name}</option>)}
                  </select>
                  <input value={x.description} onChange={e => set({ description: e.target.value })} placeholder={isDist ? 'e.g. Tax withheld' : 'e.g. Late interest'} aria-label="Description" className="h-8 w-48 rounded border border-input bg-transparent px-2 text-sm" />
                  <select value={x.accountId} onChange={e => set({ accountId: e.target.value })} aria-label="Account" className="h-8 max-w-[16rem] rounded border border-input bg-transparent px-2 text-sm">
                    <option value="">Account…</option>
                    {extraAccounts.map(a => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                  </select>
                  <input value={x.amount} onChange={e => set({ amount: e.target.value })} inputMode="decimal" placeholder="0.00" aria-label="Amount" className="h-8 w-28 rounded border border-input bg-transparent px-2 text-right text-sm tabular-nums" />
                  <button type="button" onClick={() => setExtras(list => list.filter((_, j) => j !== i))} className="text-xs text-muted-foreground hover:text-foreground">Remove</button>
                </div>
              )
            })}
            <button
              type="button"
              onClick={() => setExtras(list => [...list, { lpEntityId: rows[0]?.lpEntityId ?? '', description: '', accountId: '', amount: '' }])}
              disabled={rows.length === 0}
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              {isDist ? '+ Add a deduction (fee, tax withheld, unpaid call)' : '+ Add a charge (late interest, expenses, fees owed)'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" onClick={issue} disabled={issuing || enteredTotal + (isDist ? enteredCarry : 0) <= 0}>
              {issuing && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}{isDist ? 'Declare distribution' : 'Issue call'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setShowCall(false)} disabled={issuing}>Cancel</Button>
            {msg && (
              <span className={`text-sm flex items-center gap-1 ${msg.ok ? 'text-success' : 'text-warning'}`}>
                {msg.ok ? <Check className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}{msg.text}
              </span>
            )}
          </div>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <div className="flex items-center gap-2 text-muted-foreground text-sm"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
      ) : rows.length === 0 ? (
        <EmptyState
          action={fundSeg && (
            <Button size="sm" variant="outline" asChild>
              <Link href={`/funds/${fundSeg}/opening-balances`}>Import opening balances</Link>
            </Button>
          )}
        >
          No capital accounts yet. Add a partner above, or start from opening balances.
        </EmptyState>
      ) : (
        <CapitalRollforwardTable
          rows={rows}
          scope={period ? { preset: period.preset, start: period.start } : { preset: 'itd' }}
          fmt={fmt}
          search={search}
          metrics
          lpHref={fundSeg ? (id) => `/funds/${fundSeg}/capital-accounts/${id}` : undefined}
        />
      )}

      {calls.length > 0 && (
        <div>
          <p className="text-sm font-medium mb-2 mt-4">Issued calls</p>
          <div className="space-y-2">
            {calls.map(c => (
              <div key={c.id} className="border rounded-card p-3">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium flex items-center gap-2">{c.callDate} · {fmt(c.total)} <StatusBadge r={c} verb="funded" /></span>
                  <span className="text-xs text-muted-foreground">
                    {c.scope === 'fund_wide' ? 'Fund-wide' : 'Per-LP'}{c.dueDate ? ` · due ${c.dueDate}` : ''}
                    {c.status !== 'settled' ? ` · ${fmt(c.outstanding)} outstanding` : ''}
                  </span>
                </div>
                {c.description && <p className="text-xs text-muted-foreground mt-0.5">{c.description}</p>}
                <div className="mt-2 text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5">
                  {c.lines.map(l => (
                    <span key={l.lpEntityId} className={l.status === 'settled' ? 'text-muted-foreground/70' : ''}>
                      {l.name}: <span className="tabular-nums">{fmt(l.amount)}</span>
                      {lineNote(l, 'funded') && <span className="ml-1 text-[11px]">({lineNote(l, 'funded')})</span>}
                    </span>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {c.lines.map(line => <SettlementReviewAction key={line.id} kind="call" line={line} onChanged={load} />)}
                  <NoticeAction kind="capital_call" id={c.id} lines={c.lines} fmt={fmt} />
                  <IlpaDownload kind="capital_call" id={c.id} />
                  {c.settled > 0 && <div className="mt-2"><ReceiptAction callId={c.id} fmt={fmt} /></div>}
                  <Button size="sm" variant="outline" className="mt-2" onClick={() => setReviewing(r => (r === c.id ? null : c.id))}>
                    {reviewing === c.id ? 'Hide review' : 'Review'}
                  </Button>
                </div>
                {reviewing === c.id && (
                  <CallActivity
                    call={c}
                    calls={calls}
                    partners={rows.map(r => ({ lpEntityId: r.lpEntityId, name: r.name, commitment: r.commitment, called: r.called == null ? null : r.called - (r.recontributed ?? 0) }))}
                    fmt={fmt}
                    fileName={`${(fundName ?? 'Fund').replace(/[^\w .,-]/g, '')} - Capital Call ${c.dueDate ? `Due ${c.dueDate}` : c.callDate}.xlsx`}
                  />
                )}
                <RecordChecklists recordType="capital_call" subjectId={c.id} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Declared distributions — the outbound register, read the same way. */}
      {distsLoading && <p role="status" className="text-sm text-muted-foreground">Loading distributions…</p>}
      {dists.length > 0 && (
        <div>
          <p className="text-sm font-medium mb-2 mt-4">Declared distributions</p>
          <div className="space-y-2">
            {dists.map(d => (
              <div key={d.distributionId} className="border rounded-card p-3">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium flex items-center gap-2">{d.date} · {fmt(d.total)} <StatusBadge r={d} verb="paid" /></span>
                  <span className="text-xs text-muted-foreground">
                    {d.splitMethod === 'waterfall' ? 'Waterfall' : d.splitMethod === 'pro_rata' ? 'Pro-rata by capital' : 'Manual split'}
                    {d.carryTotal > 0 ? ` · carry ${fmt(d.carryTotal)}` : ''}
                    {d.status !== 'settled' ? ` · ${fmt(d.outstanding)} unpaid` : ''}
                  </span>
                </div>
                {d.description && <p className="text-xs text-muted-foreground mt-0.5">{d.description}</p>}
                {d.tiers && (
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Return of capital {fmt(d.tiers.returnOfCapital)}
                    {d.tiers.preferred > 0 ? ` · preferred ${fmt(d.tiers.preferred)}` : ''}
                    {d.tiers.catchUp > 0 ? ` · catch-up ${fmt(d.tiers.catchUp)}` : ''}
                    {` · profit to LPs ${fmt(d.tiers.profitToLP)} · carry ${fmt(d.tiers.carry)}`}
                  </p>
                )}
                <div className="mt-2 text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5">
                  {d.lines.map(l => (
                    <span key={l.id} className={l.status === 'settled' ? 'text-muted-foreground/70' : ''}>
                      {l.name}{l.role === 'carry' ? ' (carry)' : ''}: <span className="tabular-nums">{fmt(l.amount)}</span>
                      {lineNote(l, 'paid') && <span className="ml-1 text-[11px]">({lineNote(l, 'paid')})</span>}
                    </span>
                  ))}
                </div>
                {d.lines.map(line => <SettlementReviewAction key={line.id} kind="distribution" line={line} onChanged={load} />)}
                <DistributionAdminCheck id={d.distributionId} check={d.adminCheck} onChanged={load} />
                <DistributionSignOff id={d.distributionId} signOff={d.signOff} onChanged={load} />
                <NoticeAction kind="distribution" id={d.distributionId} lines={d.lines} fmt={fmt} />
                <div className="mt-2 flex flex-wrap gap-2">
                  <DistributionWorkbookLink id={d.distributionId} />
                  {isAdmin && <DistributionPayoutLink id={d.distributionId} />}
                  <IlpaDownload kind="distribution" id={d.distributionId} />
                  {isAdmin && <DistributionVoid id={d.distributionId} paid={d.lines.reduce((s, l) => s + l.settled, 0)} onChanged={load} />}
                </div>
                <RecordChecklists recordType="distribution" subjectId={d.distributionId} />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Reported observations remain editable alongside accounting records. */}
      {(
        <div className="pt-6">
          <div className="rounded-card border p-4 text-sm text-muted-foreground">
            Enter reported balances or compare them with the books on the{' '}
            <Link href="/lps/capital" className="text-foreground underline underline-offset-4">LP capital accounts</Link>{' '}
            page.
          </div>
        </div>
      )}

      {/* GP / associate entity economics — a DIFFERENT access domain from the capital accounts
          it sits beside. It carries the partners' carry points and carry accrued/paid, so a
          member who can read capital accounts is not thereby entitled to it. Its own API is
          gated to gp_economics too; this only spares them a panel that would fail to load.

          It also renders itself to nothing on an ordinary vehicle. */}
      {canReadGpEconomics && (
        <div className="pt-6">
          <GpPanel isAdmin={isAdmin} />
        </div>
      )}

      {/* Each partner's bank details for distributions, masked; admins enter, verify and reveal. */}
      {rows.length > 0 && (
        <details className="group border rounded-lg mt-6">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium">
            <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" />
            Partner bank details
          </summary>
          <div className="px-3 pb-3">
            <PartnerBankDetails partners={rows.map(r => ({ id: r.lpEntityId, name: r.name }))} isAdmin={isAdmin} />
          </div>
        </details>
      )}

      {/* The subscription line or other borrowing: its balance and each draw, repayment and interest
          payment, which the ILPA performance file reads (lib/accounting/credit-facility.ts). */}
      <details className="group border rounded-lg mt-6">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium">
          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" />
          Credit facilities
          <span className="ml-1 text-xs font-normal text-muted-foreground">
            a subscription line or other borrowing: draws, repayments, interest and fees
          </span>
        </summary>
        <div className="border-t p-3">
          <CreditFacilityPanel canWrite={canWriteLpCapital} />
        </div>
      </details>

      {/* Reconciliation is available throughout the life of the entity. */}
      {(
      <details className="group border rounded-lg mt-6">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium">
          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90" />
          Tie out to an administrator&rsquo;s statement
          <span className="ml-1 text-xs font-normal text-muted-foreground">
            compare reported balances with the books, per partner and period
          </span>
        </summary>
        <div className="border-t p-3">
          <ReconciliationPanel />
        </div>
      </details>
      )}
    </div>
  )
}
