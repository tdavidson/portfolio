'use client'

import { use, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Check, Flag, Loader2, MinusCircle, RefreshCw, RotateCcw, Zap } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ChecklistStatusBadge, ItemStatusBadge, VIA_LABEL, progressLabel } from '@/components/checklists/badges'
import type { Checklist, ChecklistItem, ItemStatus } from '@/lib/checklists/types'

/**
 * One checklist (lib/checklists). A client page, so it declares nothing in page-domains.ts:
 * /api/checklists/[id] checks read on the checklist's record type to open it and write to work or
 * review it.
 */
export default function ChecklistPage(props: { params: Promise<{ id: string }> }) {
  const { id } = use(props.params)
  const [checklist, setChecklist] = useState<Checklist | null>(null)
  const [canWork, setCanWork] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [details, setDetails] = useState(false)
  const [running, setRunning] = useState(false)

  const load = useCallback(() => {
    fetch(`/api/checklists/${id}`)
      .then(async r => {
        const body = await r.json()
        if (!r.ok) throw new Error(body.error ?? 'Could not load the checklist.')
        setChecklist(body.checklist)
        setCanWork(body.canWork === true)
      })
      .catch(e => setError((e as Error).message))
  }, [id])
  useEffect(() => { load() }, [load])

  async function runChecks() {
    setRunning(true)
    const r = await fetch(`/api/checklists/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'run_checks' }) })
    const body = await r.json().catch(() => ({}))
    setRunning(false)
    if (!r.ok) { setError(body.error ?? 'The checks could not run.'); return }
    setChecklist(body.checklist)
  }

  if (error && !checklist) return <div className="p-4 md:p-8"><p className="text-sm text-destructive">{error}</p></div>
  if (!checklist) return <div className="p-4 md:p-8"><p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</p></div>

  const items = checklist.items ?? []
  const editable = canWork && checklist.status !== 'approved'
  const hasChecks = items.some(i => i.autoCheck)

  return (
    <div className="p-4 md:p-8">
      <div className="max-w-4xl space-y-4">
        <Link href="/checklists" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" />Checklists
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight">{checklist.title}</h1>
            <p className="text-sm text-muted-foreground">
              {checklist.templateName}, version {checklist.templateVersion} · <span className="tabular-nums">{progressLabel(checklist.counts)}</span> settled
              {checklist.counts.flagged > 0 && <> · <span className="text-warning">{checklist.counts.flagged} flagged</span></>}
            </p>
          </div>
          <ChecklistStatusBadge status={checklist.status} />
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setDetails(d => !d)}>{details ? 'Hide details' : 'Show details'}</Button>
          {editable && hasChecks && (
            <Button variant="outline" size="sm" onClick={runChecks} disabled={running}>
              {running ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}Run automatic checks
            </Button>
          )}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}

        <ol className="divide-y rounded-card border bg-card">
          {items.map((item, i) => (
            <ItemRow key={item.id} index={i + 1} item={item} checklistId={checklist.id} details={details} editable={editable}
              onChange={c => { setChecklist(c); setError(null) }} onError={setError} />
          ))}
        </ol>

        <ReviewPanel checklist={checklist} canWork={canWork} onChange={setChecklist} />
      </div>
    </div>
  )
}

function ItemRow({ index, item, checklistId, details, editable, onChange, onError }: {
  index: number
  item: ChecklistItem
  checklistId: string
  details: boolean
  editable: boolean
  onChange: (c: Checklist) => void
  onError: (e: string) => void
}) {
  const [pending, setPending] = useState<ItemStatus | null>(null)
  const [note, setNote] = useState(item.note ?? '')
  const [busy, setBusy] = useState(false)

  async function save(status: ItemStatus, withNote?: string) {
    setBusy(true)
    const r = await fetch(`/api/checklists/${checklistId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: item.id, status, ...(withNote !== undefined ? { note: withNote } : {}) }),
    })
    const body = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { onError(body.error ?? 'Could not save the item.'); return }
    setPending(null)
    onChange(body.checklist)
  }

  const needsNote = pending === 'not_applicable' || pending === 'flagged'

  return (
    <li className="space-y-2 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-medium">
            <span className="mr-2 tabular-nums text-muted-foreground">{index}.</span>{item.label}
            {item.required && <span className="ml-2 text-xs font-normal text-muted-foreground">Required</span>}
            {item.autoCheck && <Zap className="ml-1.5 inline h-3.5 w-3.5 text-muted-foreground" aria-label="Automatic check" />}
          </p>
          {item.status !== 'open' && item.doneVia && (
            <p className="text-xs text-muted-foreground">
              {item.doneVia === 'automatic' ? 'Ticked by an automatic check' : `By ${item.doneByEmail ?? 'a member'} ${VIA_LABEL[item.doneVia] ?? ''}`}
              {item.doneAt && `, ${new Date(item.doneAt).toLocaleDateString()}`}
            </p>
          )}
        </div>
        <ItemStatusBadge status={item.status} />
      </div>

      {details && (
        <dl className="grid gap-1 text-sm md:grid-cols-[8rem_1fr]">
          {item.control && <><dt className="text-muted-foreground">Control</dt><dd>{item.control}</dd></>}
          {item.evidenceExpected && <><dt className="text-muted-foreground">Evidence</dt><dd>{item.evidenceExpected}</dd></>}
          {item.howTo && <><dt className="text-muted-foreground">How to</dt><dd>{item.howTo}</dd></>}
        </dl>
      )}

      {item.checkResult && (
        <p className={`text-sm ${item.checkResult.passed ? 'text-success' : 'text-warning'}`}>
          {item.checkResult.passed ? 'Check passed: ' : 'Check not passing: '}{item.checkResult.summary}
        </p>
      )}
      {item.note && <p className="text-sm"><span className="text-muted-foreground">Note: </span>{item.note}</p>}
      {item.evidence.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-sm">
          {item.evidence.map((e, i) => (
            <li key={i}>
              {e.label && <span className="text-muted-foreground">{e.label}: </span>}
              {e.kind === 'link' && /^https?:\/\//.test(e.value)
                ? <a href={e.value} target="_blank" rel="noreferrer" className="underline">{e.value}</a>
                : e.value}
            </li>
          ))}
        </ul>
      )}

      {editable && (
        pending ? (
          <div className="space-y-2">
            <Textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder={pending === 'not_applicable' ? 'Why it does not apply' : pending === 'flagged' ? 'What is wrong' : 'What you checked (optional)'}
              rows={2}
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy || (needsNote && !note.trim())} onClick={() => save(pending, note)}>
                {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {item.status !== 'done' && <Button size="sm" variant="outline" disabled={busy} onClick={() => setPending('done')}><Check className="mr-1 h-3.5 w-3.5" />Done</Button>}
            {item.status !== 'not_applicable' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPending('not_applicable')}><MinusCircle className="mr-1 h-3.5 w-3.5" />Not applicable</Button>}
            {item.status !== 'flagged' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPending('flagged')}><Flag className="mr-1 h-3.5 w-3.5" />Flag</Button>}
            {item.status !== 'open' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => save('open')}><RotateCcw className="mr-1 h-3.5 w-3.5" />Reopen</Button>}
          </div>
        )
      )}
    </li>
  )
}

function ReviewPanel({ checklist, canWork, onChange }: { checklist: Checklist; canWork: boolean; onChange: (c: Checklist) => void }) {
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsAck, setNeedsAck] = useState(false)

  async function review(decision: 'approve' | 'decline' | 'reopen', acknowledgeOpen = false) {
    setBusy(true)
    setError(null)
    const r = await fetch(`/api/checklists/${checklist.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'review', decision, comment, acknowledge_open: acknowledgeOpen }),
    })
    const body = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) {
      setError(body.error ?? 'Could not record the review.')
      setNeedsAck(body.needsAcknowledgement === true)
      return
    }
    setNeedsAck(false)
    setComment('')
    onChange(body.checklist)
  }

  const r = checklist.review
  return (
    <section className="space-y-3 rounded-card border bg-card p-4">
      <h2 className="text-base font-semibold">Review</h2>
      {r && (
        <p className="text-sm">
          {checklist.status === 'approved' ? 'Approved' : checklist.status === 'declined' ? 'Declined' : 'Reopened'} by {r.byEmail ?? 'a member'}
          {r.at && `, ${new Date(r.at).toLocaleDateString()}`}.
          {r.selfApproved && ' The reviewer also worked items; nobody else in the fund could review it.'}
          {r.openAtApproval > 0 && ` Approved with ${r.openAtApproval} item${r.openAtApproval === 1 ? '' : 's'} still open.`}
          {r.comment && <span className="mt-1 block text-muted-foreground">{r.comment}</span>}
        </p>
      )}
      {canWork ? (
        <>
          <Textarea
            value={comment}
            onChange={e => setComment(e.target.value)}
            rows={2}
            placeholder={checklist.status === 'approved' ? 'Why it is being reopened' : 'A note for the record (required to decline)'}
          />
          {error && <p className="text-sm text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {checklist.status === 'approved' ? (
              <Button size="sm" variant="outline" disabled={busy || !comment.trim()} onClick={() => review('reopen')}>Reopen</Button>
            ) : (
              <>
                {needsAck
                  ? <Button size="sm" disabled={busy} onClick={() => review('approve', true)}>Approve anyway</Button>
                  : <Button size="sm" disabled={busy} onClick={() => review('approve')}>Approve</Button>}
                <Button size="sm" variant="outline" disabled={busy || !comment.trim()} onClick={() => review('decline')}>Decline</Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Whoever worked items cannot approve while someone else in the fund can.</p>
        </>
      ) : !r ? (
        <p className="text-sm text-muted-foreground">Not reviewed yet.</p>
      ) : null}
    </section>
  )
}
