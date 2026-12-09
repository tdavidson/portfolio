'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownLeft, ArrowRightLeft, ArrowUpRight, ChevronDown, FileText, Loader2, Plus, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { useCurrency, formatCurrency } from '@/components/currency-context'
import { FundReviewCard, resolveSummary, type FundReviewDecision, type FundReviewItem } from '@/components/fund-review-card'
import { FundHoldingNavs, type NavStatementRow } from '@/components/fund-holding-navs'
import { FundPositionChart } from '@/components/fund-position-chart'
import { fundPositionSeries } from '@/lib/portfolio/fund-position-series'
import { useCanWrite } from '@/components/access-context'
import { latestOnly } from '@/lib/portfolio/latest-only'
import { investingEntities, type EntityChoice } from '@/lib/portfolio/investing-entities'

interface RegisterEvent {
  id: string
  kind: 'call' | 'distribution' | 'refund'
  event_date: string
  amount: number
  notice_number: string | null
  status: 'draft' | 'confirmed'
  investment_transaction_id: string | null
  recallable_amount: number
}

/** Which Add dialog is open: a notice (call or distribution) or a NAV statement. */
type RegisterDialog = 'notice' | 'nav' | null

/** What a NAV save, edit or delete did to the ledger, said back (lib/portfolio/fof-nav.ts). */
function bookingText(json: any): string | null {
  const later: string[] = (Array.isArray(json?.later) ? json.later : []).map((b: any) => b?.message).filter(Boolean)
  const parts = [json?.booking?.message, ...later.map(m => `Newer statement: ${m}`)].filter(Boolean)
  return parts.length ? parts.join(' ') : null
}

/**
 * One fund holding, for one of the entities that holds it: its register of notices received and the
 * manager NAVs recorded against it.
 *
 * Confirming a notice books its transaction. Saving, editing or deleting a NAV books, re-books or
 * takes back its mark on the server (lib/portfolio/fof-nav.ts) — there is no separate "book the
 * mark" step, and the panel says what each save did to the ledger. Two entities holding the same
 * fund are two positions, so the panel shows one entity at a time and switches between them.
 *
 * Rendered inline on the holding's page (/companies/[id]) — the register lives where the holding does.
 * Recording happens in dialogs, opened from the register's one Add menu (capital call, distribution,
 * NAV statement and, when the page passes `onAddTransaction`, the generic transaction form), so the
 * page shows the register itself rather than three always-open forms.
 */
export function FundHoldingDetail({
  companyId, vehicleId = null, onChanged, onAddTransaction, onTransferCost,
}: {
  companyId: string
  /** The entity to open the register for. Omitted: the holding's first entity by name. */
  vehicleId?: string | null
  onChanged?: () => void
  /** Opens the page's generic Add Transaction dialog — offered last in the Add menu, as the advanced path. */
  onAddTransaction?: () => void
  /** Opens the page's cost transfer dialog — a rarely used move, so it sits in the Add menu too. */
  onTransferCost?: () => void
}) {
  const currency = useCurrency()
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [events, setEvents] = useState<RegisterEvent[]>([])
  const [navs, setNavs] = useState<NavStatementRow[]>([])
  /** The entity shown. Null until the holding's first notice or statement names one. */
  const [entity, setEntity] = useState<string | null>(vehicleId)
  /** The holding's entities the caller can see. */
  const [held, setHeld] = useState<EntityChoice[]>([])
  /** Every investing entity the caller may record against, for a holding with no entity yet. */
  const [choices, setChoices] = useState<EntityChoice[]>([])
  const [chosenVehicle, setChosenVehicle] = useState('')
  const [reviews, setReviews] = useState<FundReviewItem[]>([])
  const [reviewsWarning, setReviewsWarning] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<RegisterDialog>(null)

  const [eventForm, setEventForm] = useState({ kind: 'call', eventDate: '', amount: '' })
  const [navForm, setNavForm] = useState({ asOfDate: '', reportedNav: '', basis: 'final' })

  const canWrite = useCanWrite('portfolio', 'investments')
  const guard = useMemo(() => latestOnly(), [])
  /** The entity the shown data was loaded for, so a load that names it does not trigger a second one. */
  const loadedFor = useRef<string | null | undefined>(undefined)

  /** Loads the register for `ent`. Only the first load shows the full loading state. */
  const load = useCallback(async (ent: string | null) => {
    const current = guard.begin()
    if (loadedFor.current === undefined) setLoading(true)
    try {
      const qs = ent ? `?entity=${encodeURIComponent(ent)}` : ''
      const res = await fetch(`/api/portfolio/fund-holdings/${companyId}${qs}`)
      const json = await res.json()
      if (!current()) return
      setName(json?.holding?.name ?? '')
      setEvents(json?.events ?? [])
      setNavs(json?.navStatements ?? [])
      setHeld(json?.vehicles ?? [])
      const names = new Map(((json?.vehicles ?? []) as EntityChoice[]).map(v => [v.id, v]))
      setReviews(((json?.reviews ?? []) as any[]).map(r => ({
        id: r.id, issue_type: r.issue_type, payload: r.payload, context_snippet: r.context_snippet ?? null,
        company: null, vehicle: r.vehicle_id ? names.get(r.vehicle_id) ?? { id: r.vehicle_id, name: 'This entity' } : null,
      })))
      setReviewsWarning(json?.reviewsWarning ?? null)
      const shown: string | null = json?.vehicleId ?? null
      loadedFor.current = shown
      setEntity(shown)
    } finally {
      if (current()) setLoading(false)
    }
  }, [companyId, guard])

  // The prop can change on a mounted instance (Plan C mounts this on a company page).
  useEffect(() => { setEntity(vehicleId) }, [vehicleId])

  useEffect(() => {
    if (loadedFor.current !== undefined && entity === loadedFor.current) return
    void load(entity)
  }, [entity, load])

  useEffect(() => {
    let cancelled = false
    fetch('/api/entities')
      .then(r => (r.ok ? r.json() : []))
      .then(rows => { if (!cancelled) setChoices(investingEntities(rows)) })
      .catch(() => { if (!cancelled) setChoices([]) })
    return () => { cancelled = true }
  }, [])

  const fmt = (v: number) => formatCurrency(Number(v), currency)
  const positionPoints = useMemo(() => fundPositionSeries(events, navs), [events, navs])
  const entityName = held.find(v => v.id === entity)?.name ?? choices.find(v => v.id === entity)?.name ?? null
  /** Where a new notice or statement goes: the entity shown, or the one just chosen. */
  const target = entity ?? (chosenVehicle || null)

  async function send(url: string, init: RequestInit): Promise<any | null> {
    setBusy(true); setNotice(null)
    try {
      const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...init })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setNotice(json?.error ?? 'That did not save.'); return null }
      return json
    } finally {
      setBusy(false)
    }
  }

  /** Opens an Add dialog. A notice dialog opens on the kind the menu named. */
  function openDialog(which: 'call' | 'distribution' | 'nav') {
    setMenuOpen(false); setNotice(null)
    if (which === 'nav') { setDialog('nav'); return }
    setEventForm(f => ({ ...f, kind: which }))
    setDialog('notice')
  }

  async function addEvent() {
    if (!eventForm.eventDate || !eventForm.amount) { setNotice('A date and an amount are required.'); return }
    if (!target) { setNotice('Choose which entity holds this fund.'); return }
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/events`, {
      method: 'POST',
      body: JSON.stringify({ kind: eventForm.kind, eventDate: eventForm.eventDate, amount: Number(eventForm.amount), vehicleId: target }),
    })
    if (!json) return
    setEventForm({ kind: 'call', eventDate: '', amount: '' })
    setDialog(null)
    setNotice('Notice recorded as a draft. Confirm it below to book it.')
    await load(target); onChanged?.()
  }

  async function confirmEvent(eventId: string) {
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/events`, { method: 'PATCH', body: JSON.stringify({ eventId }) })
    if (!json) return
    const said = [
      json.skipped === 'before_ledger_start' ? 'Recorded, not posted — this notice predates the ledger start date.' : null,
      json.ledgerSkipped ? `Confirmed, not booked: ${json.ledgerSkipped}` : null,
      ...(Array.isArray(json.navRebooked) ? json.navRebooked : [])
        .map((b: any) => b?.message).filter(Boolean).map((m: string) => `NAV re-booked: ${m}`),
    ].filter(Boolean)
    setNotice(said.length ? said.join(' ') : null)
    await load(entity); onChanged?.()
  }

  async function addNav() {
    if (!navForm.asOfDate || !navForm.reportedNav) { setNotice('A valuation date and a NAV are required.'); return }
    if (!target) { setNotice('Choose which entity holds this fund.'); return }
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/nav`, {
      method: 'POST',
      body: JSON.stringify({ asOfDate: navForm.asOfDate, reportedNav: Number(navForm.reportedNav), basis: navForm.basis, vehicleId: target }),
    })
    if (!json) return
    setNavForm({ asOfDate: '', reportedNav: '', basis: 'final' })
    setDialog(null)
    setNotice(bookingText(json))
    await load(target); onChanged?.()
  }

  async function editNav(navId: string, fields: { reportedNav: number; basis: string }): Promise<boolean> {
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/nav`, { method: 'PATCH', body: JSON.stringify({ navId, ...fields }) })
    if (!json) return false
    setNotice(bookingText(json))
    await load(entity); onChanged?.()
    return true
  }

  /** Re-book the newest statement's mark, for one left stale by a later ledger change (the close names this). */
  async function rebookNav() {
    if (!entity) return
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/nav`, {
      method: 'POST', body: JSON.stringify({ rebook: true, vehicleId: entity }),
    })
    if (!json) return
    setNotice(bookingText(json))
    await load(entity); onChanged?.()
  }

  async function deleteNav(navId: string) {
    if (!window.confirm('Delete this statement? Its mark comes off the ledger.')) return
    const json = await send(`/api/portfolio/fund-holdings/${companyId}/nav?navId=${encodeURIComponent(navId)}`, { method: 'DELETE' })
    if (!json) return
    setNotice(bookingText(json) ?? 'Statement deleted; its mark is off the ledger.')
    await load(entity); onChanged?.()
  }

  async function resolveReview(id: string, decision: FundReviewDecision) {
    const json = await send(`/api/review/${id}/resolve`, { method: 'POST', body: JSON.stringify(decision) })
    if (!json) { await load(entity); return }
    setNotice(resolveSummary(json))
    await load(entity); onChanged?.()
  }

  const entityPicker = (id: string) => (
    <select
      id={id}
      value={chosenVehicle}
      onChange={e => setChosenVehicle(e.target.value)}
      className="border rounded-lg px-2 py-1 text-sm h-9 w-full max-w-xs bg-background"
    >
      <option value="">Choose an entity…</option>
      {choices.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
    </select>
  )

  /** In a dialog: where the record goes, and — for a holding with no entity yet — the choice of one. */
  const dialogEntity = entity ? (
    <p className="text-sm text-muted-foreground">For <span className="font-medium text-foreground">{entityName ?? 'this entity'}</span>.</p>
  ) : (
    <div className="space-y-1">
      <Label htmlFor="dialog-vehicle">Which entity holds this fund?</Label>
      {entityPicker('dialog-vehicle')}
      <p className="text-xs text-muted-foreground">Recorded with this entry. A notice with no entity cannot be confirmed to the ledger.</p>
    </div>
  )

  const dialogNotice = notice && <p role="alert" className="text-sm text-destructive">{notice}</p>

  const menuItems: { key: string; label: string; hint: string; icon: typeof Plus; onSelect: () => void }[] = [
    { key: 'call', label: 'Capital call', hint: 'A notice to pay in capital', icon: ArrowUpRight, onSelect: () => openDialog('call') },
    { key: 'distribution', label: 'Distribution', hint: 'Cash the manager sent back', icon: ArrowDownLeft, onSelect: () => openDialog('distribution') },
    { key: 'nav', label: 'NAV statement', hint: 'The manager’s reported value', icon: FileText, onSelect: () => openDialog('nav') },
    ...(onAddTransaction ? [{
      key: 'transaction', label: 'Other transaction', hint: 'The full transaction form (advanced)', icon: SlidersHorizontal,
      onSelect: () => { setMenuOpen(false); onAddTransaction() },
    }] : []),
    ...(onTransferCost ? [{
      key: 'transfer', label: 'Transfer cost', hint: 'Move cost basis to another holding', icon: ArrowRightLeft,
      onSelect: () => { setMenuOpen(false); onTransferCost() },
    }] : []),
  ]

  // The one Add menu. It sits in the "Position over time" heading when there is a chart, and on a
  // row of its own only before the register has anything to chart.
  const addMenu = canWrite ? (
    <Popover open={menuOpen} onOpenChange={setMenuOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 h-8 py-2 text-muted-foreground hover:text-foreground" aria-haspopup="menu">
          <Plus className="h-3.5 w-3.5" />Add<ChevronDown className="h-3.5 w-3.5 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1">
        {menuItems.map(({ key, label, hint, icon: Icon, onSelect }) => (
          <button
            key={key}
            type="button"
            className="flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
            onClick={onSelect}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
            <span>
              <span className="block font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  ) : null
  const hasChart = !loading && (events.length > 0 || navs.length > 0)

  return (
    <section className="space-y-3" aria-label={name ? `${name} register` : 'Fund register'}>
      {!hasChart && addMenu && <div className="flex items-center justify-end gap-2">{addMenu}</div>}

        {loading ? (
          <div className="p-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-6">
            {notice && !dialog && <p role="status" className="text-sm">{notice}</p>}

            {/* WHICH ENTITY. Each entity's commitment, notices and statements are its own position. */}
            {held.length > 1 ? (
              <div className="flex flex-wrap items-center gap-2">
                <Label htmlFor="holding-entity">Entity</Label>
                <select
                  id="holding-entity"
                  value={entity ?? ''}
                  onChange={e => setEntity(e.target.value || null)}
                  className="border rounded-lg px-2 py-1 text-sm h-9 bg-background"
                >
                  {held.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </select>
                <span className="text-xs text-muted-foreground">Each entity holds its own commitment, notices and statements.</span>
              </div>
            ) : entity ? null : (
              <div className="space-y-1 rounded-lg border border-warning bg-warning-subtle p-3">
                <Label htmlFor="holding-vehicle">Which entity holds this fund?</Label>
                {entityPicker('holding-vehicle')}
                <p className="text-sm text-muted-foreground">
                  Recorded with the first notice or statement. A notice with no entity cannot be confirmed to the ledger.
                </p>
              </div>
            )}

            {(events.length > 0 || navs.length > 0) && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-medium">Position over time</h3>
                  {addMenu}
                </div>
                <FundPositionChart points={positionPoints} />
              </section>
            )}

            {reviewsWarning && <p role="alert" className="text-sm text-warning">{reviewsWarning}</p>}
            {reviews.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-base font-medium">From the manager&rsquo;s emails</h3>
                <p className="text-xs text-muted-foreground">Read from documents the manager sent. Nothing is recorded until you approve it.</p>
                {reviews.map(r => (
                  <FundReviewCard
                    key={r.id} item={r} entities={choices} busy={busy} showHolding={false} readOnly={!canWrite}
                    onResolve={d => resolveReview(r.id, d)}
                  />
                ))}
              </section>
            )}

            {events.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-base font-medium">Notices received</h3>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {events.map(e => (
                      <TableRow key={e.id}>
                        <TableCell className="tabular-nums">{e.event_date}</TableCell>
                        <TableCell>{e.kind === 'refund' ? 'Refund of capital' : e.kind === 'call' ? 'Call' : 'Distribution'}</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(e.amount)}</TableCell>
                        <TableCell className="text-xs">
                          {e.status === 'confirmed'
                            ? (e.investment_transaction_id ? 'Confirmed · posted' : 'Confirmed · memo only')
                            : 'Draft'}
                        </TableCell>
                        <TableCell className="text-right">
                          {canWrite && e.status === 'draft' && (
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => confirmEvent(e.id)}>
                              Confirm
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            )}

            {navs.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-base font-medium">Manager NAV statements</h3>
                <FundHoldingNavs navs={navs} busy={busy} readOnly={!canWrite} onEdit={editNav} onDelete={deleteNav}
                                 onRebook={entity ? rebookNav : undefined} />
              </section>
            )}
          </div>
        )}

      {canWrite && (
        <Dialog open={dialog === 'notice'} onOpenChange={o => { if (!o) { setDialog(null); setNotice(null) } }}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{eventForm.kind === 'distribution' ? 'Record a distribution' : eventForm.kind === 'refund' ? 'Record a refund of capital' : 'Record a capital call'}</DialogTitle>
              <DialogDescription>
                Saved as a draft notice. Confirm it in the register to book its transaction.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); void addEvent() }}>
              {dialogEntity}
              <div className="space-y-1">
                <Label htmlFor="ev-kind">Kind</Label>
                <select
                  id="ev-kind"
                  value={eventForm.kind}
                  onChange={e => setEventForm(f => ({ ...f, kind: e.target.value }))}
                  className="border rounded-lg px-2 py-1 text-sm h-9 w-full bg-background"
                >
                  <option value="call">Call</option>
                  <option value="distribution">Distribution</option>
                  <option value="refund">Refund of capital (reduces contributions)</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="ev-date">Date</Label>
                  <Input id="ev-date" type="date" value={eventForm.eventDate}
                         onChange={e => setEventForm(f => ({ ...f, eventDate: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ev-amount">Amount</Label>
                  <Input id="ev-amount" type="number" className="tabular-nums" value={eventForm.amount}
                         onChange={e => setEventForm(f => ({ ...f, amount: e.target.value }))} />
                </div>
              </div>
              {dialogNotice}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => { setDialog(null); setNotice(null) }}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}Record</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {canWrite && (
        <Dialog open={dialog === 'nav'} onOpenChange={o => { if (!o) { setDialog(null); setNotice(null) } }}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Record a NAV statement</DialogTitle>
              <DialogDescription>
                The valuation date is the manager&rsquo;s, not the date it arrived. Saving a statement books its mark to
                the ledger at that date; editing or deleting one re-books or removes it.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); void addNav() }}>
              {dialogEntity}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="nav-date">As of</Label>
                  <Input id="nav-date" type="date" value={navForm.asOfDate}
                         onChange={e => setNavForm(f => ({ ...f, asOfDate: e.target.value }))} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="nav-value">Reported NAV</Label>
                  <Input id="nav-value" type="number" className="tabular-nums" value={navForm.reportedNav}
                         onChange={e => setNavForm(f => ({ ...f, reportedNav: e.target.value }))} />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="nav-basis">Basis</Label>
                <select
                  id="nav-basis"
                  value={navForm.basis}
                  onChange={e => setNavForm(f => ({ ...f, basis: e.target.value }))}
                  className="border rounded-lg px-2 py-1 text-sm h-9 w-full bg-background"
                >
                  <option value="final">Final</option>
                  <option value="preliminary">Preliminary</option>
                  <option value="estimate">Estimate</option>
                </select>
              </div>
              {dialogNotice}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => { setDialog(null); setNotice(null) }}>Cancel</Button>
                <Button type="submit" disabled={busy}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}Record</Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </section>
  )
}
