'use client'

// Wallet accounts and their ledgers (lib/crypto-wallets): any number of on-chain addresses or exchange
// accounts per entity, each with its history of token movements, like a bank account and its
// statement. Tokens map to the holding they are reported under and to the fund's asset groups.
// Posting turns classified movements into holding transactions (lib/crypto-wallets/posting.ts);
// the Books tab sets up daily token prices and the cutover from a lump holding.

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Loader2, Plus, RefreshCw, Upload, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useFeatureVisibility } from '@/components/feature-visibility-context'
import { formatCurrencyPrice } from '@/components/currency-context'
import { CADENCE_LABEL, ENTRY_MODE_LABEL, WEEKDAYS } from '@/lib/crypto-wallets/cadence'

interface Wallet {
  id: string; vehicle: string | null; kind: string; chain: string; address: string; label: string | null
  provider: string; syncEnabled: boolean; active: boolean; holdingId: string | null
  lastSyncedAt: string | null; lastSyncError: string | null; historyComplete: boolean; historyFrom: string | null
  unclassified: number; spam: number; verifiedAt?: string | null
}
interface LedgerRow {
  id: string; walletId: string; date: string; txHash: string | null; chain: string; tokenId: string | null; symbol: string | null
  direction: 'in' | 'out'; units: string; valueUsd: number | null; isFee: boolean; counterparty: string | null
  operation: string | null; classification: string; status: string; flag: string | null; flagText: string | null; note: string | null
  paysForCompanyId: string | null; incomeKind: string | null
}
interface PlanLine { kind: 'investment' | 'proceeds' | 'income'; companyId: string; memo: string; units: number | null; cost?: number; gross?: number; amount?: number; inKind?: number; fee?: number }
interface PlanGroup { key: string; date: string; vehicle: string | null; walletLabel: string | null; rowIds: string[]; lines: PlanLine[]; noEntry: boolean; problem: string | null; holdingNames: Record<string, string> }
interface CutoverLine { companyId: string; holding: string; symbols: string[]; units: string; price: number | null; value: number | null; valueFrom: string | null; cost: number; alreadyHeld: boolean }
interface CutoverPlan {
  vehicle: string; date: string; source: { id: string; name: string; cost: number; marks: number } | null; lines: CutoverLine[]
  costMoved: number; rowsCovered: number; unmapped: string[]; problems: string[]; existing: { cutover_date: string } | null
}
interface FeedPlan { companyId: string; holding: string; symbol: string; status: 'created' | 'exists' | 'other'; feedId: string | null }
interface Token {
  id: string; key: string; chain: string; symbol: string; name: string | null; status: string; valuation: string
  verified: boolean | null; holdingId: string | null; holding: string | null; groupId: string | null; group: string | null
  units: string; observedUnits: string | null; observedValueUsd: number | null; observedAsOf: string | null
}
interface Group { id: string; name: string; sortOrder: number; cashEquivalent?: boolean; tokens: number }
interface StatementLine {
  tokenId: string; symbol: string; opening: string; in: string; out: string; closing: string
  chainUnits: string | null; chainAsOf: string | null; difference: string | null; movements: number
}
interface Statement { walletId: string; label: string | null; vehicle: string | null; from: string; to: string; lines: StatementLine[] }
interface CompositionLine {
  key: string; label: string; valueUsd: number | null; pct: number | null; tokens: number; units: string | null; priceUsd: number | null
  priorValueUsd?: number | null; changeUsd?: number | null; priorPct?: number | null
}
interface Composition {
  asOf: string; by: string; totalValueUsd: number; unvalued: string[]; valuedBy?: { price: number; wallet: number }; lines: CompositionLine[]
  compareTo: string | null; priorTotalValueUsd: number | null
}
interface Entity { id: string; name: string; active?: boolean }
interface MarkLine {
  companyId: string; holding: string; vehicle: string; symbol: string | null; units: number | null; price: number | null; quoteDate: string | null
  ledgerCarrying: number | null; value: number | null; delta: number | null; problem: string | null
}
interface MarkPreview { date: string; lines: MarkLine[]; toBook: number }
interface StageResult {
  date: string
  status: 'draft' | 'posted'
  movements: { posted: number; transactions: number; notReady: number; problems: string[] }
  marks: { booked: number; skipped: number; problems: string[] }
}
interface Holding { id: string; name: string; holdingType: string }

const CHAINS = ['evm', 'ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'binance-smart-chain', 'solana', 'bitcoin']
const CLASSIFICATIONS = ['unclassified', 'buy', 'sell', 'swap', 'transfer_internal', 'transfer_external', 'income', 'fee', 'other']
const CLASS_LABEL: Record<string, string> = {
  unclassified: 'Unclassified', buy: 'Buy', sell: 'Sell', swap: 'Swap', transfer_internal: 'Between own wallets',
  transfer_external: 'Transfer out or in', income: 'Income', fee: 'Fee', spam: 'Spam', other: 'Other',
}
const SELECT = 'border rounded-lg px-2 py-1 text-sm h-9 bg-background'
const SELECT_SM = 'border rounded-lg px-2 py-1 text-xs h-7 bg-background'

const todayIso = () => new Date().toISOString().slice(0, 10)

function shortAddress(a: string) {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/** A decimal string to at most 8 places, grouped, an outflow or a negative in accounting parentheses. */
function units(u: string | null, negative = false): string {
  if (u === null) return '—'
  const [i, f = ''] = u.replace(/^-/, '').split('.')
  const frac = f.slice(0, 8).replace(/0+$/, '')
  const text = `${BigInt(i || '0').toLocaleString('en-US')}${frac ? `.${frac}` : ''}`
  return (negative || u.startsWith('-')) && text !== '0' ? `(${text})` : text
}

function usd(v: number | null, negative = false): string {
  if (v === null) return '—'
  return formatCurrencyPrice(negative ? -Math.abs(v) : v, 'USD')
}

async function call<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init ? { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } } : undefined)
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error ?? `Request failed (${res.status}).`)
  return body as T
}

function Message({ error, note }: { error: string | null; note: string | null }) {
  return (
    <>
      {error && <p className="flex items-start gap-1.5 text-sm text-destructive"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{error}</p>}
      {note && <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><Check className="h-4 w-4 mt-0.5 shrink-0 text-success" />{note}</p>}
    </>
  )
}

export default function WalletsPage() {
  const fv = useFeatureVisibility()
  const [tab, setTab] = useState('wallets')
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [entities, setEntities] = useState<Entity[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [ledgerWallet, setLedgerWallet] = useState<string>('')

  const loadWallets = useCallback(async () => {
    try {
      const { wallets } = await call<{ wallets: Wallet[] }>('/api/crypto/wallets')
      setWallets(wallets)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    void loadWallets()
    fetch('/api/entities').then(r => (r.ok ? r.json() : [])).then(rows => setEntities((rows ?? []).filter((e: Entity) => e.active !== false))).catch(() => setEntities([]))
  }, [loadWallets])

  const say = (n: string | null, e: string | null = null) => { setNote(n); setError(e) }

  return (
    <div className="p-4 md:py-8 md:pl-8 md:pr-4 w-full space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">{fv.investments === 'admin' && <Lock className="h-4 w-4 text-warning" />}Wallets</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Each wallet or exchange account is kept like a bank account: its history of token movements, read from the chain or imported.
          Classify the movements, map each token to the holding it is reported under, and group tokens for reporting.
        </p>
      </div>
      <Message error={error} note={note} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="wallets">Wallets</TabsTrigger>
          <TabsTrigger value="ledger">Ledger</TabsTrigger>
          <TabsTrigger value="statement">Statement</TabsTrigger>
          <TabsTrigger value="tokens">Tokens</TabsTrigger>
          <TabsTrigger value="composition">Composition</TabsTrigger>
          <TabsTrigger value="books">Books</TabsTrigger>
        </TabsList>
        <TabsContent value="wallets" className="space-y-4">
          {!loaded ? <Spinner text="Loading wallets…" /> : (
            <WalletsTab wallets={wallets} entities={entities} reload={loadWallets} say={say}
              openLedger={id => { setLedgerWallet(id); setTab('ledger') }} />
          )}
          <SettingsCard say={say} />
        </TabsContent>
        <TabsContent value="ledger"><LedgerTab wallets={wallets} walletId={ledgerWallet} setWalletId={setLedgerWallet} say={say} onChange={loadWallets} /></TabsContent>
        <TabsContent value="statement"><StatementTab wallets={wallets} walletId={ledgerWallet} setWalletId={setLedgerWallet} say={say} /></TabsContent>
        <TabsContent value="tokens"><TokensTab say={say} /></TabsContent>
        <TabsContent value="composition"><CompositionTab say={say} /></TabsContent>
        <TabsContent value="books"><BooksTab entities={entities} say={say} /></TabsContent>
      </Tabs>
    </div>
  )
}

function Spinner({ text }: { text: string }) {
  return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{text}</div>
}

type Say = (note: string | null, error?: string | null) => void

// ---------------------------------------------------------------------------
// Wallets
// ---------------------------------------------------------------------------

function WalletsTab({ wallets, entities, reload, say, openLedger }: {
  wallets: Wallet[]; entities: Entity[]; reload: () => Promise<void>; say: Say; openLedger: (id: string) => void
}) {
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [importFor, setImportFor] = useState<string | null>(null)
  const [keyFor, setKeyFor] = useState<string | null>(null)
  const [keyForm, setKeyForm] = useState({ apiKey: '', apiSecret: '' })
  const [verifyFor, setVerifyFor] = useState<string | null>(null)
  const [verifyForm, setVerifyForm] = useState({ method: 'signed_message', note: '' })
  const [form, setForm] = useState({ vehicle: '', kind: 'onchain', chain: 'evm', address: '', label: '', historyFrom: '', sync: true })

  const accounts = wallets.filter(w => !w.holdingId)
  const byEntity = useMemo(() => {
    const m = new Map<string, Wallet[]>()
    for (const w of accounts) m.set(w.vehicle ?? 'No entity', [...(m.get(w.vehicle ?? 'No entity') ?? []), w])
    return Array.from(m.entries()).sort(([a], [b]) => a.localeCompare(b))
  }, [accounts])

  async function add() {
    setBusy('add')
    try {
      await call('/api/crypto/wallets', { method: 'POST', body: JSON.stringify({
        vehicle: form.vehicle, kind: form.kind, chain: form.chain, address: form.address.trim(), label: form.label.trim() || null,
        history_from: form.historyFrom || null, sync_enabled: form.kind === 'onchain' ? form.sync : false,
        // A Gemini account reads its history through a read-only API key, saved next.
        ...(form.kind === 'exchange' && form.chain.trim().toLowerCase() === 'gemini' ? { provider: 'gemini' } : {}),
      }) })
      setAdding(false)
      setForm(f => ({ ...f, address: '', label: '' }))
      say('Wallet added. Sync it to read its history.')
      await reload()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  async function verify(w: Wallet, method: string | null) {
    setBusy(w.id)
    try {
      await call(`/api/crypto/wallets/${w.id}/verify`, { method: 'POST', body: JSON.stringify({ method, note: verifyForm.note.trim() || null }) })
      setVerifyFor(null)
      setVerifyForm({ method: 'signed_message', note: '' })
      say(method ? 'Proof of control recorded.' : 'Proof of control cleared.')
      await reload()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  async function sync(w: Wallet) {
    setBusy(w.id)
    try {
      const r = await call<{ added: number; flagged: number; positions: number; complete: boolean }>(`/api/crypto/wallets/${w.id}/sync`, { method: 'POST' })
      say(`${r.added} new movement${r.added === 1 ? '' : 's'}${r.flagged ? `, ${r.flagged} set aside as likely spam` : ''}.${r.complete ? '' : ' The history is long, so the next sync carries on from here.'}`)
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null); await reload() }
  }

  async function saveKey(w: Wallet) {
    setBusy(w.id)
    try {
      const r = await call<{ saved: boolean }>(`/api/crypto/wallets/${w.id}/credentials`, { method: 'POST', body: JSON.stringify(keyForm) })
      setKeyFor(null); setKeyForm({ apiKey: '', apiSecret: '' })
      say(r.saved ? 'Key saved. The account now syncs every day; sync it now to read its history.' : 'Key removed. The account no longer syncs.')
      await reload()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  async function toggle(w: Wallet, patch: Record<string, unknown>) {
    setBusy(w.id)
    try { await call('/api/crypto/wallets', { method: 'POST', body: JSON.stringify({ id: w.id, ...patch }) }); await reload() }
    catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  async function importCsv(w: Wallet, file: File) {
    setBusy(w.id)
    try {
      const csv = await file.text()
      const r = await call<{ added: number; flagged: number; read: number; skipped: { line: number; reason: string }[] }>(`/api/crypto/wallets/${w.id}/import`, { method: 'POST', body: JSON.stringify({ csv }) })
      const skipped = r.skipped.length ? ` Skipped ${r.skipped.length} line${r.skipped.length === 1 ? '' : 's'}: ${r.skipped.slice(0, 3).map(s => `line ${s.line}, ${s.reason}`).join('; ')}.` : ''
      say(`Read ${r.read} movement${r.read === 1 ? '' : 's'}, ${r.added} new.${skipped}`)
      setImportFor(null)
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null); await reload() }
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-base font-medium">Wallet accounts</h2>
        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setAdding(a => !a)} disabled={entities.length === 0}>
          <Plus className="h-3.5 w-3.5 mr-1" />Add a wallet
        </Button>
      </div>

      {adding && (
        <div className="rounded-card border p-3 space-y-3">
          <div className="grid gap-3 md:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="w-entity" className="text-xs">Held by</Label>
              <select id="w-entity" value={form.vehicle} onChange={e => setForm(f => ({ ...f, vehicle: e.target.value }))} className={`${SELECT} w-full`}>
                <option value="">Choose an entity…</option>
                {entities.map(e => <option key={e.id} value={e.name}>{e.name}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="w-kind" className="text-xs">Kind</Label>
              <select id="w-kind" value={form.kind} onChange={e => setForm(f => ({ ...f, kind: e.target.value, chain: e.target.value === 'exchange' ? '' : 'evm' }))} className={`${SELECT} w-full`}>
                <option value="onchain">On-chain address</option>
                <option value="exchange">Exchange account</option>
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="w-chain" className="text-xs">{form.kind === 'exchange' ? 'Exchange' : 'Chain'}</Label>
              {form.kind === 'exchange' ? (
                <Input id="w-chain" value={form.chain} placeholder="exchange name" onChange={e => setForm(f => ({ ...f, chain: e.target.value }))} />
              ) : (
                <select id="w-chain" value={form.chain} onChange={e => setForm(f => ({ ...f, chain: e.target.value }))} className={`${SELECT} w-full`}>
                  {CHAINS.map(c => <option key={c} value={c}>{c === 'evm' ? 'Every EVM chain' : c}</option>)}
                </select>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor="w-from" className="text-xs">History from (optional)</Label>
              <Input id="w-from" type="date" value={form.historyFrom} onChange={e => setForm(f => ({ ...f, historyFrom: e.target.value }))} />
            </div>
            <div className="space-y-1 md:col-span-2">
              <Label htmlFor="w-address" className="text-xs">{form.kind === 'exchange' ? 'Account name or number' : 'Address'}</Label>
              <Input id="w-address" className="font-mono text-xs" value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} />
            </div>
            <div className="space-y-1 md:col-span-2">
              <Label htmlFor="w-label" className="text-xs">Label</Label>
              <Input id="w-label" value={form.label} placeholder="Treasury, stablecoins, cold storage…" onChange={e => setForm(f => ({ ...f, label: e.target.value }))} />
            </div>
          </div>
          {form.kind === 'onchain' && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.sync} onChange={e => setForm(f => ({ ...f, sync: e.target.checked }))} />
              Read new movements every day
            </label>
          )}
          <p className="text-xs text-muted-foreground">
            A public, watch-only address, never a key or a seed phrase. Nothing here can move funds.
            Exchange accounts are filled from a CSV export.
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={add} disabled={busy === 'add' || !form.vehicle || !form.address.trim() || !form.chain.trim()}>Add wallet</Button>
            <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No wallet accounts yet. Add an address to read its history, or an exchange account to import a CSV.</p>
      ) : (
        <div className="border rounded-card overflow-x-auto">
          <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="text-left px-3 py-2 font-medium">Wallet</th>
                <th className="text-left px-3 py-2 font-medium">Chain</th>
                <th className="text-left px-3 py-2 font-medium">Last read</th>
                <th className="text-right px-3 py-2 font-medium">To classify</th>
                <th className="text-left px-3 py-2 font-medium">Daily</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {byEntity.map(([entity, ws]) => (
                <Fragment key={entity}>
                  <tr className="border-b bg-muted/30"><td colSpan={6} className="px-3 py-1.5 text-xs font-medium text-muted-foreground">{entity}</td></tr>
                  {ws.map(w => (
                    <Fragment key={w.id}>
                      <tr className={`border-b last:border-b-0 ${w.active ? '' : 'text-muted-foreground'}`}>
                        <td className="px-3 py-2">
                          <span className="font-medium">{w.label ?? shortAddress(w.address)}</span>
                          {w.label && <span className="ml-2 font-mono text-xs text-muted-foreground">{shortAddress(w.address)}</span>}
                          {!w.active && <span className="ml-2 text-xs">inactive</span>}
                          {w.verifiedAt
                            ? <span className="ml-2 text-xs text-success inline-flex items-center gap-0.5" title={`Control shown ${new Date(w.verifiedAt).toLocaleDateString()}`}><Check className="h-3 w-3" />verified</span>
                            : <span className="ml-2 text-xs text-muted-foreground">not verified</span>}
                        </td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">{w.kind === 'exchange' ? `${w.chain} (exchange)` : w.chain}</td>
                        <td className="px-3 py-2 text-xs tabular-nums">
                          {w.lastSyncedAt ? new Date(w.lastSyncedAt).toLocaleDateString() : <span className="text-muted-foreground">never</span>}
                          {w.lastSyncedAt && !w.historyComplete && <span className="ml-1 text-sm text-warning">history still loading</span>}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          <button className="underline-offset-2 hover:underline" onClick={() => openLedger(w.id)}>{w.unclassified}</button>
                          {w.spam > 0 && <span className="ml-1 text-xs text-muted-foreground">+{w.spam} spam</span>}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          {w.provider === 'zerion' || w.provider === 'bitcoin' || w.provider === 'gemini' ? (
                            <input type="checkbox" aria-label="Read every day" checked={w.syncEnabled} disabled={busy === w.id} onChange={e => void toggle(w, { sync_enabled: e.target.checked })} />
                          ) : <span className="text-muted-foreground">CSV</span>}
                        </td>
                        <td className="px-3 py-2 text-right space-x-1">
                          {w.provider === 'gemini' && (
                            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy === w.id} onClick={() => setKeyFor(keyFor === w.id ? null : w.id)}>API key</Button>
                          )}
                          {(w.provider === 'zerion' || w.provider === 'bitcoin' || w.provider === 'gemini') && (
                            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy === w.id} onClick={() => void sync(w)}>
                              {busy === w.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}<span className="ml-1">Sync</span>
                            </Button>
                          )}
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy === w.id} onClick={() => setImportFor(importFor === w.id ? null : w.id)}>
                            <Upload className="h-3.5 w-3.5 mr-1" />CSV
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={busy === w.id} onClick={() => setVerifyFor(verifyFor === w.id ? null : w.id)}>
                            {w.verifiedAt ? 'Verified' : 'Verify'}
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy === w.id} onClick={() => void toggle(w, { active: !w.active })}>
                            {w.active ? 'Deactivate' : 'Reactivate'}
                          </Button>
                        </td>
                      </tr>
                      {w.lastSyncError && (
                        <tr className="border-b"><td colSpan={6} className="px-3 py-1.5 text-sm text-destructive whitespace-normal">{w.lastSyncError}</td></tr>
                      )}
                      {keyFor === w.id && (
                        <tr className="border-b">
                          <td colSpan={6} className="px-3 py-2 whitespace-normal">
                            <div className="flex flex-wrap items-end gap-2">
                              <p className="text-sm text-muted-foreground w-full">
                                A Gemini API key with the Auditor role only: it can read balances and history, and cannot trade or withdraw. Stored encrypted; admins only. Leave both empty to remove it.
                              </p>
                              <Input placeholder="API key" value={keyForm.apiKey} onChange={e => setKeyForm(f => ({ ...f, apiKey: e.target.value }))} className="h-8 w-64" autoComplete="off" />
                              <Input placeholder="API secret" type="password" value={keyForm.apiSecret} onChange={e => setKeyForm(f => ({ ...f, apiSecret: e.target.value }))} className="h-8 w-64" autoComplete="off" />
                              <Button size="sm" className="h-8" disabled={busy === w.id} onClick={() => void saveKey(w)}>Save</Button>
                              <Button size="sm" variant="ghost" className="h-8" onClick={() => setKeyFor(null)}>Cancel</Button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {verifyFor === w.id && (
                        <tr className="border-b">
                          <td colSpan={6} className="px-3 py-2 whitespace-normal">
                            <div className="flex flex-wrap items-end gap-2">
                              <p className="text-sm text-muted-foreground w-full">
                                How the fund showed it controls this {w.kind === 'exchange' ? 'account' : 'address'}. Anyone can watch any address, so until then the wallet is an assertion, not evidence.
                              </p>
                              <select value={verifyForm.method} onChange={e => setVerifyForm(f => ({ ...f, method: e.target.value }))} className={SELECT_SM}>
                                <option value="signed_message">Signed message</option>
                                <option value="test_transaction">Test transaction</option>
                                <option value="custodian_statement">Custodian or exchange statement</option>
                              </select>
                              <Input placeholder="Where the evidence is kept (optional)" value={verifyForm.note} onChange={e => setVerifyForm(f => ({ ...f, note: e.target.value }))} className="h-8 w-72" />
                              <Button size="sm" className="h-8" disabled={busy === w.id} onClick={() => void verify(w, verifyForm.method)}>Record</Button>
                              {w.verifiedAt && <Button size="sm" variant="ghost" className="h-8" disabled={busy === w.id} onClick={() => void verify(w, null)}>Clear</Button>}
                              <Button size="sm" variant="ghost" className="h-8" onClick={() => setVerifyFor(null)}>Cancel</Button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {importFor === w.id && (
                        <tr className="border-b">
                          <td colSpan={6} className="px-3 py-2 text-xs text-muted-foreground whitespace-normal space-y-2">
                            <p>
                              A CSV with a header row. Needed: <span className="font-medium">date</span>, <span className="font-medium">token</span> (symbol)
                              and <span className="font-medium">amount</span> (negative for money out, or a <span className="font-medium">direction</span> column).
                              Optional: tx_hash, contract, value_usd, fee, counterparty, note. Rows already imported are skipped.
                            </p>
                            <input type="file" accept=".csv,text/csv" disabled={busy === w.id} onChange={e => { const f = e.target.files?.[0]; if (f) void importCsv(w, f) }} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function SettingsCard({ say }: { say: Say }) {
  const [state, setState] = useState<'settings' | 'environment' | null | undefined>(undefined)
  const [line, setLine] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    call<{ zerionKey: 'settings' | 'environment' | null; digitalAssetsLine?: boolean }>('/api/crypto/settings')
      .then(r => { setState(r.zerionKey); setLine(r.digitalAssetsLine === true) })
      .catch(() => setState(undefined))
  }, [])
  async function saveLine(v: boolean) {
    setBusy(true)
    try {
      const r = await call<{ digitalAssetsLine?: boolean }>('/api/crypto/settings', { method: 'POST', body: JSON.stringify({ digital_assets_line: v }) })
      setLine(r.digitalAssetsLine === true)
      say(v ? 'The balance sheet now shows digital assets as their own line.' : 'Digital assets are back inside the investment lines.')
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(false) }
  }
  // Admins only: anyone else is refused, and the card stays hidden.
  if (state === undefined) return null
  async function save(value: string | null) {
    setBusy(true)
    try {
      const r = await call<{ zerionKey: 'settings' | 'environment' | null }>('/api/crypto/settings', { method: 'POST', body: JSON.stringify({ zerion_api_key: value }) })
      setState(r.zerionKey); setKey('')
      say(value ? 'History key saved.' : 'History key removed.')
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(false) }
  }
  return (
    <section className="rounded-card border p-3 space-y-2">
      <h2 className="text-base font-medium">Wallet settings</h2>
      <p className="text-sm font-medium">History provider key</p>
      <p className="text-xs text-muted-foreground">
        EVM and Solana history is read from Zerion, which needs an API key (its free developer plan is enough for a few wallets).
        Bitcoin history needs no key. {state === 'settings' ? 'A key is saved for this fund.' : state === 'environment' ? 'The deployment supplies a key; one saved here takes its place.' : 'No key yet.'}
      </p>
      <div className="flex gap-2 max-w-xl">
        <Input type="password" value={key} placeholder="Paste a Zerion API key" onChange={e => setKey(e.target.value)} autoComplete="off" />
        <Button size="sm" className="h-9" disabled={busy || !key.trim()} onClick={() => void save(key.trim())}>Save</Button>
        {state === 'settings' && <Button size="sm" variant="ghost" className="h-9" disabled={busy} onClick={() => void save(null)}>Remove</Button>}
      </div>
      <p className="text-sm font-medium pt-2">Balance sheet</p>
      <label className="flex items-start gap-2 text-sm max-w-xl">
        <input type="checkbox" className="mt-1" checked={line} disabled={busy} onChange={e => void saveLine(e.target.checked)} />
        <span>
          Show digital assets as their own line (&ldquo;Digital assets, at fair value&rdquo;) instead of inside the investment lines.
          <span className="block text-xs text-muted-foreground">Presentation only. Asset groups marked Cash equivalent on the Tokens tab show as cash equivalents either way.</span>
        </span>
      </label>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

function LedgerTab({ wallets, walletId, setWalletId, say, onChange }: {
  wallets: Wallet[]; walletId: string; setWalletId: (id: string) => void; say: Say; onChange: () => Promise<void>
}) {
  const [rows, setRows] = useState<LedgerRow[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState('unmatched')
  const [classification, setClassification] = useState('')
  const [includeSpam, setIncludeSpam] = useState(false)
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulk, setBulk] = useState('')
  const [review, setReview] = useState<{ groups: PlanGroup[]; ready: number; blocked: number } | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [posting, setPosting] = useState(false)
  const [editValue, setEditValue] = useState<{ id: string; text: string } | null>(null)
  const [holdings, setHoldings] = useState<Holding[]>([])
  const limit = 100

  useEffect(() => {
    fetch('/api/companies?holdings=all').then(r => (r.ok ? r.json() : [])).then(rows => setHoldings(rows ?? [])).catch(() => setHoldings([]))
  }, [])
  const walletName = useMemo(() => new Map(wallets.map(w => [w.id, w.label ?? shortAddress(w.address)])), [wallets])

  const load = useCallback(async () => {
    setLoading(true)
    const p = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    if (walletId) p.set('walletId', walletId)
    if (status) p.set('status', status)
    if (classification) p.set('classification', classification)
    if (includeSpam) p.set('includeSpam', 'true')
    try {
      const r = await call<{ rows: LedgerRow[]; total: number }>(`/api/crypto/ledger?${p}`)
      setRows(r.rows); setTotal(r.total); setSelected(new Set())
    } catch (e) { say(null, (e as Error).message) } finally { setLoading(false) }
  }, [walletId, status, classification, includeSpam, offset, say])

  useEffect(() => { void load() }, [load])

  async function patch(ids: string[], body: Record<string, unknown>) {
    try {
      const r = await call<{ updated: number }>('/api/crypto/ledger', { method: 'PATCH', body: JSON.stringify({ ids, ...body }) })
      say(`${r.updated} movement${r.updated === 1 ? '' : 's'} updated.`)
      await load(); await onChange()
    } catch (e) { say(null, (e as Error).message) }
  }

  // Posting: a review of what each on-chain transaction would write, then post the ones picked.
  async function reviewPosting(ids: string[]) {
    setPosting(true)
    try {
      const r = await call<{ groups: PlanGroup[]; ready: number; blocked: number }>('/api/crypto/posting', { method: 'POST', body: JSON.stringify({ action: 'preview', ids }) })
      setReview(r)
      setPicked(new Set(r.groups.filter(g => !g.problem).map(g => g.key)))
    } catch (e) { say(null, (e as Error).message) } finally { setPosting(false) }
  }
  async function postPicked() {
    if (!review) return
    const ids = review.groups.filter(g => picked.has(g.key)).flatMap(g => g.rowIds)
    if (ids.length === 0) return
    setPosting(true)
    try {
      const r = await call<{ posted: number; transactions: number; failed: { date: string; problem: string }[]; warnings: string[] }>('/api/crypto/posting', { method: 'POST', body: JSON.stringify({ action: 'post', ids }) })
      const failed = r.failed.length ? ` ${r.failed.length} did not: ${r.failed.map(f => `${f.date}: ${f.problem}`).join(' ')}` : ''
      say(`Posted ${r.posted} transaction${r.posted === 1 ? '' : 's'} (${r.transactions} holding transaction${r.transactions === 1 ? '' : 's'}).${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`, failed ? failed.trim() : null)
      setReview(null)
      await load(); await onChange()
    } catch (e) { say(null, (e as Error).message) } finally { setPosting(false) }
  }
  async function unpost(ids: string[]) {
    setPosting(true)
    try {
      const r = await call<{ unposted: number; transactionsRemoved: number; failed: { date: string; problem: string }[] }>('/api/crypto/posting', { method: 'POST', body: JSON.stringify({ action: 'unpost', ids }) })
      say(`${r.unposted} row${r.unposted === 1 ? '' : 's'} taken back off the books (${r.transactionsRemoved} holding transaction${r.transactionsRemoved === 1 ? '' : 's'} removed).`,
        r.failed.length ? r.failed.map(f => `${f.date}: ${f.problem}`).join(' ') : null)
      await load(); await onChange()
    } catch (e) { say(null, (e as Error).message) } finally { setPosting(false) }
  }
  function saveValue(r: LedgerRow) {
    if (!editValue || editValue.id !== r.id) return
    const text = editValue.text.replace(/[$,\s]/g, '')
    setEditValue(null)
    const v = text === '' ? null : Number(text)
    if (v !== null && !(Number.isFinite(v) && v >= 0)) { say(null, 'Enter a dollar amount of zero or more.'); return }
    if (v === r.valueUsd) return
    void patch([r.id], { value_usd: v })
  }

  function applyBulk() {
    const ids = Array.from(selected)
    if (!ids.length || !bulk) return
    if (bulk === 'post') { void reviewPosting(ids); setBulk(''); return }
    if (bulk === 'unpost') { void unpost(ids); setBulk(''); return }
    if (bulk === 'ignore') void patch(ids, { status: 'ignored' })
    else if (bulk === 'restore') void patch(ids, { status: 'unmatched' })
    else void patch(ids, { classification: bulk })
    setBulk('')
  }

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label className="text-xs">Wallet</Label>
          <select value={walletId} onChange={e => { setOffset(0); setWalletId(e.target.value) }} className={SELECT}>
            <option value="">Every wallet</option>
            {wallets.filter(w => !w.holdingId).map(w => <option key={w.id} value={w.id}>{walletName.get(w.id)}{w.vehicle ? ` (${w.vehicle})` : ''}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Status</Label>
          <select value={status} onChange={e => { setOffset(0); setStatus(e.target.value) }} className={SELECT}>
            <option value="">Any</option>
            <option value="unmatched">Not posted</option>
            <option value="posted">Posted</option>
            <option value="ignored">Ignored</option>
            <option value="opening">Covered by the cutover</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Classification</Label>
          <select value={classification} onChange={e => { setOffset(0); setClassification(e.target.value) }} className={SELECT}>
            <option value="">Any</option>
            {[...CLASSIFICATIONS, 'spam'].map(c => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm h-9">
          <input type="checkbox" checked={includeSpam} onChange={e => { setOffset(0); setIncludeSpam(e.target.checked) }} />Show likely spam
        </label>
        {selected.size > 0 && (
          <div className="flex items-center gap-2 ml-auto">
            <span className="text-xs text-muted-foreground">{selected.size} selected</span>
            <select value={bulk} onChange={e => setBulk(e.target.value)} className={SELECT}>
              <option value="">Choose…</option>
              {rows.some(r => selected.has(r.id) && r.status === 'unmatched') && <option value="post">Review and post to the books</option>}
              {rows.some(r => selected.has(r.id) && r.status === 'posted') && <option value="unpost">Take off the books (unpost)</option>}
              {CLASSIFICATIONS.map(c => <option key={c} value={c}>Classify as {CLASS_LABEL[c].toLowerCase()}</option>)}
              <option value="spam">Mark as spam</option>
              <option value="ignore">Ignore</option>
              <option value="restore">Restore</option>
            </select>
            <Button size="sm" className="h-9" disabled={!bulk || posting} onClick={applyBulk}>{posting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Apply'}</Button>
          </div>
        )}
      </div>

      {review && (
        <div className="border rounded-card p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-medium">Post to the books</h2>
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setReview(null)}>Close</Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Each on-chain transaction posts whole. Pick the ones to post; a transaction that cannot post says why.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody>
                {review.groups.map(g => (
                  <tr key={g.key} className="border-b last:border-b-0 align-top">
                    <td className="py-2 pr-2 w-6">
                      <input type="checkbox" aria-label="Post this transaction" disabled={!!g.problem} checked={picked.has(g.key)}
                        onChange={e => setPicked(s => { const n = new Set(s); if (e.target.checked) n.add(g.key); else n.delete(g.key); return n })} />
                    </td>
                    <td className="py-2 pr-3 tabular-nums whitespace-nowrap">{g.date}</td>
                    <td className="py-2 pr-3 text-xs text-muted-foreground whitespace-nowrap">{g.walletLabel ?? ''}{g.vehicle ? ` (${g.vehicle})` : ''}</td>
                    <td className="py-2">
                      {g.problem ? <span className="text-sm text-warning">{g.problem}</span>
                        : g.noEntry ? <span className="text-sm text-muted-foreground">A move between the entity&apos;s own wallets: nothing to book.</span>
                        : (
                          <ul className="space-y-0.5">
                            {g.lines.map((l, i) => (
                              <li key={i} className="text-sm">
                                <span>{l.memo}</span>
                                <span className="text-muted-foreground"> · {g.holdingNames[l.companyId] ?? 'holding'} · </span>
                                <span className="tabular-nums">
                                  {l.kind === 'investment' ? `cost ${usd(l.cost ?? 0)}${l.fee ? ` incl. gas ${usd(l.fee)}` : ''}${l.inKind ? `, ${usd(l.inKind)} in kind` : ''}`
                                    : l.kind === 'proceeds' ? `proceeds ${usd(l.gross ?? 0)}${l.inKind ? ' in kind' : ''}, basis from the lots`
                                    : `income ${usd(l.amount ?? 0)} in kind`}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={posting || picked.size === 0} onClick={() => void postPicked()}>
              {posting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Post {picked.size} transaction{picked.size === 1 ? '' : 's'}
            </Button>
            {review.blocked > 0 && <span className="text-sm text-muted-foreground">{review.blocked} cannot post yet.</span>}
          </div>
        </div>
      )}

      {loading && rows.length === 0 ? <Spinner text="Loading the ledger…" /> : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No movements match. Sync a wallet or import a CSV to fill its ledger.</p>
      ) : (
        <div className="border rounded-card overflow-x-auto">
          <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-3 py-2 w-6">
                  <input type="checkbox" aria-label="Select all" checked={selected.size === rows.filter(r => r.status !== 'opening').length && selected.size > 0}
                    onChange={e => setSelected(e.target.checked ? new Set(rows.filter(r => r.status !== 'opening').map(r => r.id)) : new Set())} />
                </th>
                <th className="text-left px-3 py-2 font-medium">Date</th>
                {!walletId && <th className="text-left px-3 py-2 font-medium">Wallet</th>}
                <th className="text-left px-3 py-2 font-medium">Token</th>
                <th className="text-right px-3 py-2 font-medium">Units</th>
                <th className="text-right px-3 py-2 font-medium">Value</th>
                <th className="text-left px-3 py-2 font-medium">Counterparty</th>
                <th className="text-left px-3 py-2 font-medium">Classification</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const out = r.direction === 'out'
                const posted = r.status === 'posted' || r.status === 'opening'
                return (
                  <tr key={r.id} className={`border-b last:border-b-0 ${r.status === 'ignored' ? 'text-muted-foreground' : ''}`}>
                    <td className="px-3 py-2">
                      <input type="checkbox" aria-label="Select" disabled={r.status === 'opening'} checked={selected.has(r.id)}
                        onChange={e => setSelected(s => { const n = new Set(s); if (e.target.checked) n.add(r.id); else n.delete(r.id); return n })} />
                    </td>
                    <td className="px-3 py-2 tabular-nums">{r.date}</td>
                    {!walletId && <td className="px-3 py-2 text-xs text-muted-foreground">{walletName.get(r.walletId) ?? ''}</td>}
                    <td className="px-3 py-2">
                      {r.symbol ?? '?'}
                      {r.isFee && <span className="ml-1 text-xs text-muted-foreground">fee</span>}
                      {r.operation && <span className="ml-1 text-xs text-muted-foreground">{r.operation}</span>}
                      {r.flagText && <span className="ml-1 inline-flex items-center gap-1 text-sm text-warning" title={r.flagText}><AlertTriangle className="h-3 w-3" />{r.flagText}</span>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{units(r.units, out)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {editValue?.id === r.id ? (
                        <Input autoFocus aria-label="Dollar value" value={editValue.text} className="h-7 w-28 text-right text-xs ml-auto"
                          onChange={e => setEditValue({ id: r.id, text: e.target.value })} onBlur={() => saveValue(r)}
                          onKeyDown={e => { if (e.key === 'Enter') saveValue(r); if (e.key === 'Escape') setEditValue(null) }} />
                      ) : posted ? usd(r.valueUsd, out) : (
                        <button className="hover:underline underline-offset-2" title="Change the dollar value" onClick={() => setEditValue({ id: r.id, text: r.valueUsd === null ? '' : String(r.valueUsd) })}>
                          {r.valueUsd === null ? <span className="text-sm text-warning">add value</span> : usd(r.valueUsd, out)}
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono text-xs text-muted-foreground" title={r.counterparty ?? ''}>{r.counterparty ? shortAddress(r.counterparty) : ''}</td>
                    <td className="px-3 py-2">
                      {posted ? <span className="text-xs">{CLASS_LABEL[r.classification]} · {r.status === 'opening' ? 'covered by the cutover' : 'posted'}</span> : (
                        <div className="flex items-center gap-1">
                          <select aria-label="Classification" value={r.classification} onChange={e => void patch([r.id], { classification: e.target.value })} className={SELECT_SM}>
                            {[...CLASSIFICATIONS, 'spam'].map(c => <option key={c} value={c}>{CLASS_LABEL[c]}</option>)}
                          </select>
                          {r.classification === 'transfer_external' && out && (
                            <select aria-label="Paid for" value={r.paysForCompanyId ?? ''} onChange={e => void patch([r.id], { pays_for_company_id: e.target.value || null })} className={SELECT_SM}>
                              <option value="">Paid for…</option>
                              {holdings.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                            </select>
                          )}
                          {r.classification === 'income' && (
                            <select aria-label="Income kind" value={r.incomeKind ?? 'staking'} onChange={e => void patch([r.id], { income_kind: e.target.value })} className={SELECT_SM}>
                              <option value="staking">Staking</option>
                              <option value="airdrop">Airdrop</option>
                              <option value="other">Other</option>
                            </select>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {!posted && (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void patch([r.id], { status: r.status === 'ignored' ? 'unmatched' : 'ignored' })}>
                          {r.status === 'ignored' ? 'Restore' : 'Ignore'}
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {total > limit && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">{offset + 1} to {Math.min(offset + limit, total)} of {total}</span>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={offset === 0} onClick={() => setOffset(o => Math.max(0, o - limit))}>Newer</Button>
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={offset + limit >= total} onClick={() => setOffset(o => o + limit)}>Older</Button>
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Tokens and groups
// ---------------------------------------------------------------------------

function TokensTab({ say }: { say: Say }) {
  const [tokens, setTokens] = useState<Token[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [holdings, setHoldings] = useState<Holding[]>([])
  const [asOf, setAsOf] = useState(todayIso)
  const [showAll, setShowAll] = useState(false)
  const [loading, setLoading] = useState(true)
  const [newGroup, setNewGroup] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    const p = new URLSearchParams()
    if (asOf) p.set('asOf', asOf)
    if (showAll) { p.set('all', 'true'); p.set('includeSpam', 'true') }
    try {
      const [t, g] = await Promise.all([
        call<{ asOf: string; tokens: Token[] }>(`/api/crypto/tokens?${p}`),
        call<{ groups: Group[] } | Group[]>('/api/crypto/groups'),
      ])
      setTokens(t.tokens)
      setGroups(Array.isArray(g) ? g : g.groups)
    } catch (e) { say(null, (e as Error).message) } finally { setLoading(false) }
  }, [asOf, showAll, say])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    fetch('/api/companies?holdings=all').then(r => (r.ok ? r.json() : [])).then(rows => setHoldings(rows ?? [])).catch(() => setHoldings([]))
  }, [])

  async function update(id: string, body: Record<string, unknown>) {
    try { await call('/api/crypto/tokens', { method: 'PATCH', body: JSON.stringify({ id, ...body }) }); await load() }
    catch (e) { say(null, (e as Error).message) }
  }
  async function saveGroup(body: Record<string, unknown>) {
    try { await call('/api/crypto/groups', { method: 'POST', body: JSON.stringify(body) }); setNewGroup(''); await load() }
    catch (e) { say(null, (e as Error).message) }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">As of</Label>
            <Input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} className="h-9" />
          </div>
          <label className="flex items-center gap-2 text-sm h-9">
            <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} />Include tokens no longer held, ignored and spam
          </label>
        </div>
        {loading && tokens.length === 0 ? <Spinner text="Loading tokens…" /> : tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tokens yet. They appear as wallets are synced or imported.</p>
        ) : (
          <div className="border rounded-card overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">Token</th>
                  <th className="text-right px-3 py-2 font-medium">Ledger units</th>
                  <th className="text-right px-3 py-2 font-medium">Chain says</th>
                  <th className="text-right px-3 py-2 font-medium">Value</th>
                  <th className="text-left px-3 py-2 font-medium">Holding</th>
                  <th className="text-left px-3 py-2 font-medium">Group</th>
                  <th className="text-left px-3 py-2 font-medium">Carried at</th>
                  <th className="text-left px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {tokens.map(t => {
                  const gap = t.observedUnits !== null && t.observedUnits !== t.units
                  return (
                    <tr key={t.id} className={`border-b last:border-b-0 ${t.status === 'active' ? '' : 'text-muted-foreground'}`}>
                      <td className="px-3 py-2">
                        <span className="font-medium">{t.symbol}</span>
                        <span className="ml-2 text-xs text-muted-foreground">{t.chain}{t.name ? ` · ${t.name}` : ''}</span>
                        {t.verified === false && <span className="ml-1 text-sm text-warning">unverified</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{units(t.units)}</td>
                      <td className={`px-3 py-2 text-right tabular-nums ${gap ? 'text-warning' : ''}`} title={t.observedAsOf ? `Read ${t.observedAsOf}` : ''}>{units(t.observedUnits)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{usd(t.observedValueUsd)}</td>
                      <td className="px-3 py-2">
                        <select aria-label="Holding" value={t.holdingId ?? ''} onChange={e => void update(t.id, { holding_id: e.target.value || null })} className={`${SELECT_SM} max-w-48`}>
                          <option value="">Not mapped</option>
                          {holdings.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <select aria-label="Group" value={t.groupId ?? ''} onChange={e => void update(t.id, { group_id: e.target.value || null })} className={SELECT_SM}>
                          <option value="">Ungrouped</option>
                          {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <select aria-label="Valuation" value={t.valuation} onChange={e => void update(t.id, { valuation: e.target.value })} className={SELECT_SM}>
                          <option value="units">Units × price</option>
                          <option value="value_only">Total value only</option>
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <select aria-label="Status" value={t.status} onChange={e => void update(t.id, { status: e.target.value })} className={SELECT_SM}>
                          <option value="active">Tracked</option>
                          <option value="ignored">Ignored</option>
                          <option value="spam">Spam</option>
                        </select>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Several tokens can map to one holding: the same coin on two chains, or a token reported under a portfolio company.
          Carry a locked, staked or LP position at its total value when it has no clean per-token number.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-medium">Asset groups</h2>
        <p className="text-xs text-muted-foreground">The fund&apos;s own buckets for tokens (for example Majors, DeFi, Stablecoins), used for subtotals and the composition report.</p>
        <div className="space-y-1 max-w-md">
          {groups.map(g => (
            <GroupRow key={`${g.id}:${g.name}`} group={g} onSave={name => void saveGroup({ id: g.id, name })} onCash={v => void saveGroup({ id: g.id, cash_equivalent: v })} onRemove={() => void saveGroup({ id: g.id, remove: true })} />
          ))}
        </div>
        <div className="flex gap-2 max-w-md">
          <Input value={newGroup} placeholder="New group name" onChange={e => setNewGroup(e.target.value)} />
          <Button size="sm" className="h-9" disabled={!newGroup.trim()} onClick={() => void saveGroup({ name: newGroup.trim(), sort_order: groups.length })}>Add</Button>
        </div>
      </section>
    </div>
  )
}

function GroupRow({ group, onSave, onCash, onRemove }: { group: Group; onSave: (name: string) => void; onCash: (v: boolean) => void; onRemove: () => void }) {
  const [name, setName] = useState(group.name)
  return (
    <div className="flex items-center gap-2">
      <Input value={name} onChange={e => setName(e.target.value)} className="h-8" />
      <span className="text-xs text-muted-foreground tabular-nums w-16">{group.tokens} token{group.tokens === 1 ? '' : 's'}</span>
      <label className="flex items-center gap-1 text-xs text-muted-foreground whitespace-nowrap" title="The balance sheet shows this group's holdings as cash equivalents instead of investments.">
        <input type="checkbox" checked={group.cashEquivalent === true} onChange={e => onCash(e.target.checked)} />
        Cash equivalent
      </label>
      <Button size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!name.trim() || name === group.name} onClick={() => onSave(name.trim())}>Rename</Button>
      <Button size="sm" variant="ghost" className="h-8 px-2 text-xs" onClick={onRemove}>Remove</Button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Statement: one wallet's period, like a bank statement
// ---------------------------------------------------------------------------

function StatementTab({ wallets, walletId, setWalletId, say }: { wallets: Wallet[]; walletId: string; setWalletId: (id: string) => void; say: Say }) {
  const [to, setTo] = useState(todayIso)
  const [from, setFrom] = useState(() => `${todayIso().slice(0, 8)}01`)
  const [data, setData] = useState<Statement | null>(null)
  const [loading, setLoading] = useState(false)
  const id = walletId || wallets[0]?.id || ''

  useEffect(() => {
    if (!id || !from || !to || from > to) return
    setLoading(true)
    call<Statement>(`/api/crypto/wallets/${id}/statement?${new URLSearchParams({ from, to })}`)
      .then(setData)
      .catch(e => say(null, (e as Error).message))
      .finally(() => setLoading(false))
  }, [id, from, to, say])

  if (wallets.length === 0) return <p className="text-sm text-muted-foreground">Add a wallet first.</p>
  const gaps = data?.lines.filter(l => l.difference !== null).length ?? 0
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label className="text-xs">Wallet</Label>
          <select value={id} onChange={e => setWalletId(e.target.value)} className={SELECT}>
            {wallets.map(w => <option key={w.id} value={w.id}>{w.label || shortAddress(w.address)}{w.vehicle ? ` · ${w.vehicle}` : ''}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">From</Label>
          <Input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} className="h-9" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">To</Label>
          <Input type="date" value={to} onChange={e => setTo(e.target.value)} className="h-9" />
        </div>
      </div>
      {loading && !data ? <Spinner text="Loading…" /> : !data || data.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">No token movements or balances for this wallet up to {to}.</p>
      ) : (
        <>
          <div className="border rounded-card overflow-x-auto max-w-5xl">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">Token</th>
                  <th className="text-right px-3 py-2 font-medium">Opening {data.from}</th>
                  <th className="text-right px-3 py-2 font-medium">In</th>
                  <th className="text-right px-3 py-2 font-medium">Out</th>
                  <th className="text-right px-3 py-2 font-medium">Closing {data.to}</th>
                  <th className="text-right px-3 py-2 font-medium">Chain reports</th>
                  <th className="text-right px-3 py-2 font-medium">Difference</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map(l => (
                  <tr key={l.tokenId} className="border-b">
                    <td className="px-3 py-2">{l.symbol}{l.movements > 0 && <span className="text-xs text-muted-foreground ml-2">{l.movements} movement{l.movements === 1 ? '' : 's'}</span>}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{units(l.opening)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{units(l.in)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{units(l.out, true)}</td>
                    <td className="px-3 py-2 text-right tabular-nums font-medium">{units(l.closing)}</td>
                    <td className="px-3 py-2 text-right tabular-nums" title={l.chainAsOf ? `Read ${l.chainAsOf}` : undefined}>{units(l.chainUnits)}</td>
                    <td className={`px-3 py-2 text-right tabular-nums ${l.difference ? 'text-warning' : ''}`}>{l.difference === null ? '—' : units(l.difference)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Opening and closing units come from the ledger (spam and set-aside rows left out). Chain reports is the wallet&apos;s own last reading on or before {data.to}.
          </p>
          {gaps > 0 && (
            <p className="text-sm text-warning flex items-center gap-1">
              <AlertTriangle className="h-4 w-4" />
              {gaps} token{gaps === 1 ? '' : 's'} differ from what the chain reports. Sync the wallet, or check the Ledger tab for missing or set-aside movements.
            </p>
          )}
        </>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function CompositionTab({ say }: { say: Say }) {
  const [by, setBy] = useState('group')
  const [asOf, setAsOf] = useState(todayIso)
  const [compareTo, setCompareTo] = useState('')
  const [data, setData] = useState<Composition | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
    const p = new URLSearchParams({ by })
    if (asOf) p.set('asOf', asOf)
    if (compareTo && compareTo < asOf) p.set('compareTo', compareTo)
    call<Composition>(`/api/crypto/composition?${p}`)
      .then(setData)
      .catch(e => say(null, (e as Error).message))
      .finally(() => setLoading(false))
  }, [by, asOf, compareTo, say])

  const compared = !!data?.compareTo
  const perToken = data?.by === 'token'
  const heading: Record<string, string> = { group: 'Group', token: 'Token', holding: 'Holding', wallet: 'Wallet', chain: 'Chain', custodian: 'Custodian' }
  const change = data && data.priorTotalValueUsd !== null ? Math.round((data.totalValueUsd - data.priorTotalValueUsd) * 100) / 100 : null

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label className="text-xs">By</Label>
          <select value={by} onChange={e => setBy(e.target.value)} className={SELECT}>
            <option value="group">Asset group</option>
            <option value="token">Token</option>
            <option value="holding">Holding</option>
            <option value="custodian">Custodian</option>
            <option value="wallet">Wallet</option>
            <option value="chain">Chain</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs">As of</Label>
          <Input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} className="h-9" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Compare to</Label>
          <Input type="date" value={compareTo} max={asOf} onChange={e => setCompareTo(e.target.value)} className="h-9" />
        </div>
        {compareTo && <Button size="sm" variant="ghost" className="h-9" onClick={() => setCompareTo('')}>Clear</Button>}
      </div>
      {loading && !data ? <Spinner text="Loading…" /> : !data || data.lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing to show yet. Composition values the ledger&apos;s units at each holding&apos;s daily price on the date, or what the wallet last reported where there is no price.</p>
      ) : (
        <>
          <div className="border rounded-card overflow-x-auto max-w-5xl">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">{heading[data.by] ?? 'Line'}</th>
                  {perToken ? <>
                    <th className="text-right px-3 py-2 font-medium">Units</th>
                    <th className="text-right px-3 py-2 font-medium">Price</th>
                  </> : <th className="text-right px-3 py-2 font-medium">Tokens</th>}
                  {compared && <th className="text-right px-3 py-2 font-medium">Value {data.compareTo}</th>}
                  <th className="text-right px-3 py-2 font-medium">Value {compared ? data.asOf : ''}</th>
                  {compared && <th className="text-right px-3 py-2 font-medium">Change</th>}
                  <th className="text-right px-3 py-2 font-medium">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.lines.map(l => (
                  <tr key={l.key} className="border-b">
                    <td className="px-3 py-2">{l.label}</td>
                    {perToken ? <>
                      <td className="px-3 py-2 text-right tabular-nums">{units(l.units)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.priceUsd === null ? '—' : formatCurrencyPrice(l.priceUsd, 'USD')}</td>
                    </> : <td className="px-3 py-2 text-right tabular-nums">{l.tokens}</td>}
                    {compared && <td className="px-3 py-2 text-right tabular-nums">{usd(l.priorValueUsd ?? null)}</td>}
                    <td className="px-3 py-2 text-right tabular-nums">{usd(l.valueUsd)}</td>
                    {compared && <td className="px-3 py-2 text-right tabular-nums">{usd(l.changeUsd ?? null)}</td>}
                    <td className="px-3 py-2 text-right tabular-nums">{l.pct === null ? '—' : `${l.pct.toFixed(1)}%`}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="px-3 py-2">Total</td>
                  {perToken ? <><td /><td /></> : <td />}
                  {compared && <td className="px-3 py-2 text-right tabular-nums">{usd(data.priorTotalValueUsd)}</td>}
                  <td className="px-3 py-2 text-right tabular-nums">{usd(data.totalValueUsd)}</td>
                  {compared && <td className="px-3 py-2 text-right tabular-nums">{usd(change)}</td>}
                  <td className="px-3 py-2 text-right tabular-nums">100.0%</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            {data.valuedBy && data.valuedBy.price > 0
              ? `Priced from the daily token prices for ${data.valuedBy.price} position${data.valuedBy.price === 1 ? '' : 's'}${data.valuedBy.wallet > 0 ? `; ${data.valuedBy.wallet} at the wallet's own last reading` : ''}.`
              : 'Values are the wallet\'s own on its last reading; set up price feeds for daily prices.'}{' '}
            {data.unvalued.length > 0 && `No value for ${data.unvalued.join(', ')}.`}
          </p>
        </>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------
// Books: daily token prices and the cutover from a lump holding
// ---------------------------------------------------------------------------

function BooksTab({ entities, say }: { entities: Entity[]; say: Say }) {
  const [feeds, setFeeds] = useState<FeedPlan[] | null>(null)
  const [priceDate, setPriceDate] = useState(() => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))
  const [busy, setBusy] = useState<string | null>(null)
  const [holdings, setHoldings] = useState<Holding[]>([])
  const [cutovers, setCutovers] = useState<{ portfolio_group: string; cutover_date: string; cost_moved: number }[]>([])
  const [form, setForm] = useState({ vehicle: '', date: '', source: '' })
  const [values, setValues] = useState<Record<string, string>>({})
  const [plan, setPlan] = useState<CutoverPlan | null>(null)
  const [schedule, setSchedule] = useState<{ cadence: string; weekday: number; mode: string } | null>(null)
  const [stageDate, setStageDate] = useState(() => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))
  const [stageMode, setStageMode] = useState<'draft' | 'post'>('draft')
  const [staged, setStaged] = useState<StageResult | null>(null)
  const [markDate, setMarkDate] = useState(() => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10))
  const [marks, setMarks] = useState<MarkPreview | null>(null)
  const [skip, setSkip] = useState<Set<string>>(new Set())

  useEffect(() => {
    // Admins only: the settings route refuses anyone else, and the schedule stays hidden.
    call<{ priceCadence?: string; priceWeekday?: number; entryMode?: string }>('/api/crypto/settings')
      .then(r => setSchedule({ cadence: r.priceCadence ?? 'daily', weekday: r.priceWeekday ?? 5, mode: r.entryMode ?? 'draft' }))
      .catch(() => setSchedule(null))
  }, [])
  async function saveSchedule(next: { cadence: string; weekday: number; mode: string }) {
    setBusy('schedule')
    try {
      const r = await call<{ priceCadence: string; priceWeekday: number; entryMode: string }>('/api/crypto/settings', { method: 'POST', body: JSON.stringify({ price_cadence: next.cadence, price_weekday: next.weekday, entry_mode: next.mode }) })
      setSchedule({ cadence: r.priceCadence, weekday: r.priceWeekday, mode: r.entryMode })
      say('Schedule saved.')
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function stageNow() {
    setBusy('stage')
    try {
      const r = await call<StageResult>('/api/crypto/stage', { method: 'POST', body: JSON.stringify({ date: stageDate, status: stageMode, fetch_prices: true }) })
      setStaged(r)
      say(`${r.status === 'draft' ? 'Staged' : 'Posted'} ${r.movements.transactions} holding transaction${r.movements.transactions === 1 ? '' : 's'} and ${r.marks.booked} mark${r.marks.booked === 1 ? '' : 's'} for ${r.date}.`)
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function previewMarks() {
    setBusy('marks')
    try { setMarks(await call<MarkPreview>(`/api/crypto/marks?date=${markDate}`)); setSkip(new Set()) }
    catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function bookMarks() {
    if (!marks) return
    const picks = marks.lines.filter(l => l.delta !== null && !skip.has(`${l.companyId}|${l.vehicle}`)).map(l => ({ company_id: l.companyId, vehicle: l.vehicle }))
    if (picks.length === 0) return
    setBusy('book')
    try {
      const r = await call<{ booked: unknown[]; skipped: { holding: string; vehicle: string; reason: string }[] }>('/api/crypto/marks', { method: 'POST', body: JSON.stringify({ date: marks.date, picks }) })
      say(`${r.booked.length} mark${r.booked.length === 1 ? '' : 's'} booked for ${marks.date}.`, r.skipped.length ? r.skipped.map(x => `${x.holding} (${x.vehicle}): ${x.reason}`).join(' ') : null)
      setMarks(null)
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  const loadFeeds = useCallback(async () => {
    try { setFeeds((await call<{ feeds: FeedPlan[] }>('/api/crypto/prices')).feeds) } catch (e) { say(null, (e as Error).message) }
  }, [say])
  const loadCutovers = useCallback(async () => {
    try { setCutovers((await call<{ cutovers: any[] }>('/api/crypto/cutover')).cutovers) } catch { setCutovers([]) }
  }, [])
  useEffect(() => { void loadFeeds(); void loadCutovers() }, [loadFeeds, loadCutovers])
  useEffect(() => {
    fetch('/api/companies?holdings=all').then(r => (r.ok ? r.json() : [])).then(rows => setHoldings(rows ?? [])).catch(() => setHoldings([]))
  }, [])

  async function setupFeeds() {
    setBusy('setup')
    try {
      const r = await call<{ feeds: FeedPlan[] }>('/api/crypto/prices', { method: 'POST', body: JSON.stringify({ action: 'setup' }) })
      say(`${r.feeds.filter(f => f.status === 'created').length} price feed${r.feeds.filter(f => f.status === 'created').length === 1 ? '' : 's'} set up.`)
      await loadFeeds()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function fetchPrices() {
    setBusy('fetch')
    try {
      const r = await call<{ date: string; stored: number; errors: string[]; unpriced: string[] }>('/api/crypto/prices', { method: 'POST', body: JSON.stringify({ action: 'fetch', date: priceDate }) })
      say(`${r.stored} price${r.stored === 1 ? '' : 's'} stored for ${r.date}.`, r.unpriced.length ? `No price found for ${r.unpriced.join(', ')}.` : null)
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  const cutoverBody = (action: string) => JSON.stringify({
    action, vehicle: form.vehicle, date: form.date, sourceCompanyId: form.source || undefined,
    values: Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== '').map(([k, v]) => [k, Number(v.replace(/[$,\s]/g, ''))])),
  })
  async function previewCutover() {
    setBusy('preview')
    try { setPlan(await call<CutoverPlan>('/api/crypto/cutover', { method: 'POST', body: cutoverBody('preview') })) }
    catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function applyCutover() {
    setBusy('apply')
    try {
      const r = await call<{ warnings: string[] }>('/api/crypto/cutover', { method: 'POST', body: cutoverBody('apply') })
      say(`${form.vehicle} now holds its tokens one by one from ${form.date}.${r.warnings.length ? ` ${r.warnings.join(' ')}` : ''}`)
      setPlan(null); await loadCutovers()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }
  async function undo(vehicle: string) {
    setBusy(`undo:${vehicle}`)
    try {
      await call('/api/crypto/cutover', { method: 'POST', body: JSON.stringify({ action: 'undo', vehicle }) })
      say(`${vehicle}'s cutover was undone.`); await loadCutovers()
    } catch (e) { say(null, (e as Error).message) } finally { setBusy(null) }
  }

  const missing = (feeds ?? []).filter(f => f.status === 'created')
  return (
    <section className="space-y-6">
      <div className="space-y-3">
        <h2 className="text-base font-medium">Token prices</h2>
        <p className="text-sm text-muted-foreground max-w-3xl">
          Each holding a token is mapped to is priced like a quoted holding: one price feed and stored prices (the end of the day in UTC, from DefiLlama, or CoinGecko where DefiLlama has none). A stored price changes nothing on the books; a mark, booked below after review, records the unrealized gain or loss.
        </p>
        {feeds === null ? <Spinner text="Loading…" /> : feeds.length === 0 ? (
          <p className="text-sm text-muted-foreground">No token is mapped to a holding yet. Map tokens on the Tokens tab first.</p>
        ) : (
          <div className="border rounded-card overflow-x-auto max-w-3xl">
            <table className="w-full text-sm whitespace-nowrap">
              <thead><tr className="border-b bg-muted/50">
                <th className="text-left px-3 py-2 font-medium">Holding</th>
                <th className="text-left px-3 py-2 font-medium">Priced by</th>
                <th className="text-left px-3 py-2 font-medium">Feed</th>
              </tr></thead>
              <tbody>
                {feeds.map(f => (
                  <tr key={f.companyId} className="border-b last:border-b-0">
                    <td className="px-3 py-2">{f.holding}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{f.symbol}</td>
                    <td className="px-3 py-2 text-xs">
                      {f.status === 'exists' ? 'Token prices' : f.status === 'other' ? <span className="text-muted-foreground">Priced another way</span> : <span className="text-sm text-warning">None yet</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          {missing.length > 0 && (
            <Button size="sm" className="h-9" disabled={busy === 'setup'} onClick={() => void setupFeeds()}>
              {busy === 'setup' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Set up {missing.length} price feed{missing.length === 1 ? '' : 's'}
            </Button>
          )}
          <div className="space-y-1">
            <Label className="text-xs">Fetch prices for</Label>
            <Input type="date" value={priceDate} onChange={e => setPriceDate(e.target.value)} className="h-9" />
          </div>
          <Button size="sm" variant="outline" className="h-9" disabled={busy === 'fetch' || !priceDate} onClick={() => void fetchPrices()}>
            {busy === 'fetch' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Fetch
          </Button>
        </div>
        {schedule && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Price tokens automatically</Label>
              <select value={schedule.cadence} disabled={busy === 'schedule'} onChange={e => void saveSchedule({ ...schedule, cadence: e.target.value })} className={SELECT}>
                {Object.entries(CADENCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            {schedule.cadence === 'weekly' && (
              <div className="space-y-1">
                <Label className="text-xs">On</Label>
                <select value={schedule.weekday} disabled={busy === 'schedule'} onChange={e => void saveSchedule({ ...schedule, weekday: Number(e.target.value) })} className={SELECT}>
                  {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </select>
              </div>
            )}
            {schedule.cadence !== 'on_demand' && (
              <div className="space-y-1">
                <Label className="text-xs">On each pricing day</Label>
                <select value={schedule.mode} disabled={busy === 'schedule'} onChange={e => void saveSchedule({ ...schedule, mode: e.target.value })} className={SELECT}>
                  {Object.entries(ENTRY_MODE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
            )}
            <p className="text-xs text-muted-foreground pb-2">
              {schedule.cadence === 'on_demand' || schedule.mode === 'off'
                ? 'Fetch above works any time, whatever the schedule.'
                : `Each pricing day books the wallets' classified movements up to that day and every token holding's mark at its price${schedule.mode === 'draft' ? ', as draft journal entries to review and post' : ''}.`}
            </p>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-base font-medium">Book entries for a date</h2>
        <p className="text-sm text-muted-foreground max-w-3xl">
          What a pricing day does, for any date: fetches that day&rsquo;s prices, books every classified wallet movement up to the date as holding transactions, then each token holding&rsquo;s mark at the price. Staged entries wait in the journal as drafts to post. A newer staged mark replaces an earlier draft mark from the same month, so one mark per holding waits; month-end marks stay for the close.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">Date</Label>
            <Input type="date" value={stageDate} onChange={e => setStageDate(e.target.value)} className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Entries</Label>
            <select value={stageMode} onChange={e => setStageMode(e.target.value as 'draft' | 'post')} className={SELECT}>
              <option value="draft">Stage as drafts</option>
              <option value="post">Post</option>
            </select>
          </div>
          <Button size="sm" className="h-9" disabled={!stageDate || busy === 'stage'} onClick={() => void stageNow()}>
            {busy === 'stage' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Book entries
          </Button>
          {staged?.status === 'draft' && (staged.movements.transactions > 0 || staged.marks.booked > 0) && (
            <Link href="/funds/journal" className="text-sm underline pb-2">Review drafts in the journal</Link>
          )}
        </div>
        {staged && (staged.movements.notReady > 0 || staged.movements.problems.length > 0 || staged.marks.problems.length > 0) && (
          <div className="text-sm text-muted-foreground space-y-1">
            {staged.movements.notReady > 0 && <p>{staged.movements.notReady} wallet transaction{staged.movements.notReady === 1 ? ' is' : 's are'} not ready to book (classify or map them on the Ledger tab).</p>}
            {[...staged.movements.problems, ...staged.marks.problems].slice(0, 8).map((p, i) => <p key={i}>{p}</p>)}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-base font-medium">Book marks for a date</h2>
        <p className="text-sm text-muted-foreground max-w-3xl">
          For each token holding of each entity past its cutover: the units it holds, the stored price on or before the date, and the unrealized gain or loss that brings the books to that value. Untick any to leave, then book. Each mark is its own transaction and journal entry, posted at once. The schedule above books these by itself on each pricing day; use this to book a date by hand.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">Date</Label>
            <Input type="date" value={markDate} onChange={e => { setMarks(null); setMarkDate(e.target.value) }} className="h-9" />
          </div>
          <Button size="sm" variant="outline" className="h-9" disabled={!markDate || busy === 'marks'} onClick={() => void previewMarks()}>
            {busy === 'marks' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Review marks
          </Button>
        </div>
        {marks && (marks.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No entity is past its cutover on {marks.date}, or none holds a token holding yet.</p>
        ) : (
          <>
            <div className="border rounded-card overflow-x-auto max-w-5xl">
              <table className="w-full text-sm whitespace-nowrap">
                <thead><tr className="border-b bg-muted/50">
                  <th className="px-3 py-2" />
                  <th className="text-left px-3 py-2 font-medium">Holding</th>
                  <th className="text-left px-3 py-2 font-medium">Entity</th>
                  <th className="text-right px-3 py-2 font-medium">Units</th>
                  <th className="text-right px-3 py-2 font-medium">Price</th>
                  <th className="text-right px-3 py-2 font-medium">On the books</th>
                  <th className="text-right px-3 py-2 font-medium">Value</th>
                  <th className="text-right px-3 py-2 font-medium">Gain (loss)</th>
                </tr></thead>
                <tbody>
                  {marks.lines.map(l => {
                    const k = `${l.companyId}|${l.vehicle}`
                    return (
                      <Fragment key={k}>
                        <tr className={`border-b ${l.delta === null ? 'text-muted-foreground' : ''}`}>
                          <td className="px-3 py-2">
                            {l.delta !== null && <input type="checkbox" aria-label={`Book ${l.holding}`} checked={!skip.has(k)} onChange={e => setSkip(s0 => { const n = new Set(s0); if (e.target.checked) n.delete(k); else n.add(k); return n })} />}
                          </td>
                          <td className="px-3 py-2">{l.holding}{l.symbol && <span className="ml-1 text-xs text-muted-foreground">{l.symbol}</span>}</td>
                          <td className="px-3 py-2">{l.vehicle}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{l.units === null ? '—' : l.units.toLocaleString('en-US', { maximumFractionDigits: 8 })}</td>
                          <td className="px-3 py-2 text-right tabular-nums" title={l.quoteDate ? `Price of ${l.quoteDate}` : undefined}>{l.price === null ? '—' : formatCurrencyPrice(l.price, 'USD')}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{usd(l.ledgerCarrying)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{usd(l.value)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{usd(l.delta)}</td>
                        </tr>
                        {l.problem && <tr className="border-b"><td /><td colSpan={7} className="px-3 py-1 text-xs text-muted-foreground whitespace-normal">{l.problem}</td></tr>}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <Button size="sm" className="h-9" disabled={busy === 'book' || marks.lines.filter(l => l.delta !== null && !skip.has(`${l.companyId}|${l.vehicle}`)).length === 0} onClick={() => void bookMarks()}>
              {busy === 'book' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Book {marks.lines.filter(l => l.delta !== null && !skip.has(`${l.companyId}|${l.vehicle}`)).length} mark(s)
            </Button>
          </>
        ))}
      </div>

      <div className="space-y-3">
        <h2 className="text-base font-medium">Cutover from a lump holding</h2>
        <p className="text-sm text-muted-foreground max-w-3xl">
          An entity that carried its tokens as one holding moves to one holding per token on a date: the lump&apos;s cost is transferred to each token&apos;s holding by its share of the value, each is marked to its value that day, the lump&apos;s marks are reversed, and the ledger rows on or before the date are covered by that opening position. Movements after it are posted one by one.
        </p>
        {cutovers.length > 0 && (
          <ul className="text-sm space-y-1">
            {cutovers.map(c => (
              <li key={c.portfolio_group} className="flex items-center gap-2">
                <span>{c.portfolio_group} cut over on <span className="tabular-nums">{c.cutover_date}</span>, moving <span className="tabular-nums">{usd(Number(c.cost_moved))}</span> of cost.</span>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={busy === `undo:${c.portfolio_group}`} onClick={() => void undo(c.portfolio_group)}>Undo</Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <Label className="text-xs">Entity</Label>
            <select value={form.vehicle} onChange={e => { setPlan(null); setForm(f => ({ ...f, vehicle: e.target.value })) }} className={SELECT}>
              <option value="">Choose…</option>
              {entities.map(e => <option key={e.id} value={e.name}>{e.name}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Date</Label>
            <Input type="date" value={form.date} onChange={e => { setPlan(null); setForm(f => ({ ...f, date: e.target.value })) }} className="h-9" />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Lump holding</Label>
            <select value={form.source} onChange={e => { setPlan(null); setForm(f => ({ ...f, source: e.target.value })) }} className={SELECT}>
              <option value="">None (starting fresh)</option>
              {holdings.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
            </select>
          </div>
          <Button size="sm" variant="outline" className="h-9" disabled={!form.vehicle || !form.date || busy === 'preview'} onClick={() => void previewCutover()}>
            {busy === 'preview' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Preview
          </Button>
        </div>
        {plan && (
          <div className="space-y-2">
            {plan.problems.map((p, i) => <p key={i} className="flex items-start gap-1.5 text-sm text-warning"><AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{p}</p>)}
            <div className="border rounded-card overflow-x-auto">
              <table className="w-full text-sm whitespace-nowrap">
                <thead><tr className="border-b bg-muted/50">
                  <th className="text-left px-3 py-2 font-medium">Holding</th>
                  <th className="text-right px-3 py-2 font-medium">Units</th>
                  <th className="text-right px-3 py-2 font-medium">Price</th>
                  <th className="text-right px-3 py-2 font-medium">Value</th>
                  <th className="text-right px-3 py-2 font-medium">Cost moved</th>
                </tr></thead>
                <tbody>
                  {plan.lines.map(l => (
                    <tr key={l.companyId} className="border-b last:border-b-0">
                      <td className="px-3 py-2">{l.holding} <span className="text-xs text-muted-foreground">{l.symbols.join(', ')}</span>
                        {l.alreadyHeld && <span className="ml-1 text-xs text-muted-foreground">already on the books</span>}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{units(l.units)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{l.price === null ? '—' : formatCurrencyPrice(l.price, 'USD')}</td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {l.alreadyHeld ? '—' : (
                          <Input aria-label="Value" placeholder={l.value === null ? 'Enter value' : String(l.value)} value={values[l.companyId] ?? ''}
                            onChange={e => setValues(v => ({ ...v, [l.companyId]: e.target.value }))} className="h-7 w-32 text-right text-xs ml-auto" />
                        )}
                        {l.valueFrom === 'wallet' && <span className="block text-xs text-muted-foreground">wallet&apos;s own value</span>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{usd(l.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-sm text-muted-foreground">
              {plan.source ? `${usd(plan.costMoved)} of ${plan.source.name}'s cost moves; its marks of ${usd(plan.source.marks, plan.source.marks < 0)} are reversed. ` : ''}
              {plan.rowsCovered} ledger row{plan.rowsCovered === 1 ? '' : 's'} on or before {plan.date} will be covered. Values you type replace the shown value; preview again to see the cost split.
            </p>
            <Button size="sm" disabled={plan.problems.length > 0 || busy === 'apply' || !!plan.existing} onClick={() => void applyCutover()}>
              {busy === 'apply' && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}Apply the cutover
            </Button>
            {plan.existing && <span className="ml-2 text-sm text-muted-foreground">{plan.vehicle} already cut over on {plan.existing.cutover_date}.</span>}
          </div>
        )}
      </div>
    </section>
  )
}
