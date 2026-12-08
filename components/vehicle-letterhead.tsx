'use client'

import { useEffect, useState } from 'react'
import { ImagePlus, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BASIS_LABELS, STATEMENT_BASES, type StatementBasis } from '@/lib/accounting/statement-basis'

// A vehicle's own letterhead (logo, name, address, email) for its LP statements, notices, receipts
// and letters (lib/vehicle-letterhead.ts). Each part falls back to the fund's on its own, so the
// fund's value shows as the placeholder of a blank one. Edited from the vehicle modal and from a
// partner's capital statement, which is where the letterhead is seen.
//
// Fetched on its own because logos are too heavy for the vehicle list. The logo saves as soon as
// it's picked, like the fund logo in settings; the text parts save with the surrounding form.

interface FundDefaults { name: string | null; address: string | null; email: string | null }

/** The mailing address as the form edits it (lib/vehicle-profile.ts MailingAddress), every field text. */
export interface AddressDraft { address_line1: string; address_line2: string; city: string; region: string; postal_code: string; country: string }
const EMPTY_ADDRESS: AddressDraft = { address_line1: '', address_line2: '', city: '', region: '', postal_code: '', country: 'US' }

export interface VehicleLetterheadState {
  /** False while loading, and when the columns aren't migrated yet — the fields stay hidden. */
  available: boolean
  emailAvailable: boolean
  logo: string | null | undefined
  logoBusy: boolean
  logoErr: string | null
  pickLogo: (e: React.ChangeEvent<HTMLInputElement>) => void
  removeLogo: () => void
  name: string
  setName: (v: string) => void
  address: string
  setAddress: (v: string) => void
  email: string
  setEmail: (v: string) => void
  /** True once the mailing-address columns are migrated: the address is then edited field by field
   *  and saved as the vehicle's mailing address, which is also what its letterhead prints. */
  addressAvailable: boolean
  mailing: AddressDraft
  setMailing: (patch: Partial<AddressDraft>) => void
  fund: FundDefaults
  /** The vehicle's default capital statement basis; null while loading or when not migrated. */
  statementBasis: StatementBasis | null
  setStatementBasis: (v: StatementBasis) => void
  /** The PATCH /api/vehicles fields for the text parts. Empty until loaded, so a slow fetch can't
   *  save blanks over a letterhead that exists. */
  payload: () => Record<string, unknown>
}

export function useVehicleLetterhead(vehicleId: string): VehicleLetterheadState {
  const [available, setAvailable] = useState(false)
  const [emailAvailable, setEmailAvailable] = useState(false)
  const [logo, setLogo] = useState<string | null | undefined>(undefined)
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoErr, setLogoErr] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [email, setEmail] = useState('')
  const [addressAvailable, setAddressAvailable] = useState(false)
  const [mailing, setMailingState] = useState<AddressDraft>(EMPTY_ADDRESS)
  const [fund, setFund] = useState<FundDefaults>({ name: null, address: null, email: null })
  const [statementBasis, setStatementBasis] = useState<StatementBasis | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/vehicles?letterhead=${encodeURIComponent(vehicleId)}`).then(r => r.ok ? r.json() : null).then(data => {
      if (cancelled) return
      setAvailable(!!data?.available)
      setEmailAvailable(!!data?.emailAvailable)
      setLogo(data?.logo ?? null)
      setName(data?.name ?? '')
      setAddress(data?.address ?? '')
      setEmail(data?.email ?? '')
      setAddressAvailable(!!data?.addressAvailable)
      const m = data?.mailingAddress
      setMailingState(m ? {
        address_line1: m.address_line1 ?? '', address_line2: m.address_line2 ?? '', city: m.city ?? '',
        region: m.region ?? '', postal_code: m.postal_code ?? '', country: m.country ?? 'US',
      } : EMPTY_ADDRESS)
      if (data?.fund) setFund(data.fund)
      setStatementBasis(data?.statementBasisAvailable ? (data.statementBasis ?? 'fair_value') : null)
    }).catch(() => { if (!cancelled) setLogo(null) })
    return () => { cancelled = true }
  }, [vehicleId])

  async function saveLogo(next: string | null) {
    const previous = logo ?? null
    setLogo(next); setLogoBusy(true); setLogoErr(null)
    const res = await fetch('/api/vehicles', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: vehicleId, logo: next }),
    })
    setLogoBusy(false)
    if (!res.ok) {
      setLogo(previous)
      setLogoErr((await res.json().catch(() => ({}))).error ?? 'Could not save logo')
    }
  }

  function pickLogo(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 200 * 1024) { setLogoErr('File must be under 200KB'); return }
    const reader = new FileReader()
    reader.onload = () => { void saveLogo(reader.result as string) }
    reader.readAsDataURL(file)
  }

  return {
    available, emailAvailable, logo, logoBusy, logoErr, pickLogo, removeLogo: () => { void saveLogo(null) },
    name, setName, address, setAddress, email, setEmail, fund, statementBasis, setStatementBasis,
    addressAvailable, mailing, setMailing: patch => setMailingState(prev => ({ ...prev, ...patch })),
    payload: () => !available ? {} : {
      letterheadName: name,
      // The whole address, or null when every street field is blank (the fund's address then prints).
      // Left unsent while the fields are blank but an older free-text address is saved, so opening and
      // saving the form never wipes it.
      ...(addressAvailable
        ? ([mailing.address_line1, mailing.address_line2, mailing.city, mailing.region, mailing.postal_code].some(v => v.trim())
          ? { address: mailing }
          : address.trim() ? {} : { address: null })
        : { letterheadAddress: address }),
      ...(emailAvailable ? { letterheadEmail: email } : {}),
      ...(statementBasis ? { statementBasis } : {}),
    },
  }
}

export function VehicleLetterheadFields({ lh, vehicleName }: { lh: VehicleLetterheadState; vehicleName: string }) {
  if (!lh.available) return null
  return (
    <div className="space-y-1.5">
      <label className="text-xs text-muted-foreground">Letterhead</label>
      <p className="text-[11px] text-muted-foreground">
        Replaces the fund&rsquo;s logo, name, address and email on this vehicle&rsquo;s capital account statements, notices,
        receipts and letters. Leave a part blank to keep the fund&rsquo;s. Logo max 200KB.
      </p>
      <div className="flex items-center gap-3">
        {lh.logo ? (
          <div className="relative">
            <img src={lh.logo} alt={`${vehicleName} logo`} className="h-12 w-auto max-w-[160px] rounded-sm border bg-background object-contain p-1" />
            <button
              onClick={lh.removeLogo}
              disabled={lh.logoBusy}
              aria-label="Remove logo"
              className="absolute -top-1.5 -right-1.5 rounded-full bg-destructive p-0.5 text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent">
            <ImagePlus className="h-4 w-4" />
            {lh.logo === undefined ? 'Loading…' : 'Choose file'}
            <input type="file" accept="image/*" onChange={lh.pickLogo} className="hidden" disabled={lh.logo === undefined || lh.logoBusy} />
          </label>
        )}
        {lh.logo && (
          <label className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground">
            Replace
            <input type="file" accept="image/*" onChange={lh.pickLogo} className="hidden" disabled={lh.logoBusy} />
          </label>
        )}
        {lh.logoBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      </div>
      {lh.logoErr && <p className="text-sm text-destructive">{lh.logoErr}</p>}
      <Input value={lh.name} onChange={e => lh.setName(e.target.value)} placeholder={lh.fund.name ? `Name (fund: ${lh.fund.name})` : 'Name, e.g. Northwind Holdings'} className="h-8" />
      {lh.addressAvailable ? (
        <MailingAddressFields lh={lh} />
      ) : (
        <Textarea value={lh.address} onChange={e => lh.setAddress(e.target.value)} placeholder={lh.fund.address ? `Address (fund: ${lh.fund.address})` : 'Address'} rows={3} />
      )}
      {lh.emailAvailable && (
        <Input type="email" value={lh.email} onChange={e => lh.setEmail(e.target.value)} placeholder={lh.fund.email ? `Email (fund: ${lh.fund.email})` : 'Email'} className="h-8" />
      )}
    </div>
  )
}

/**
 * The mailing address, field by field: the same address entity_profile / set_entity_profile read
 * and write, printed in the From and Bill-to blocks of the vehicle's documents.
 */
function MailingAddressFields({ lh }: { lh: VehicleLetterheadState }) {
  const m = lh.mailing
  const blank = ![m.address_line1, m.address_line2, m.city, m.region, m.postal_code].some(v => v.trim())
  // Text typed into the old free-form address before the fields existed, shown so it can be retyped.
  const legacy = blank && lh.address.trim() ? lh.address.trim() : null
  return (
    <div className="space-y-1.5">
      <p className="text-[11px] text-muted-foreground">
        Mailing address{blank && lh.fund.address ? ` (blank prints the fund's: ${lh.fund.address.replace(/\s*\n\s*/g, ', ')})` : ''}
      </p>
      {legacy && <p className="text-[11px] text-muted-foreground">Saved as free text: {legacy.replace(/\s*\n\s*/g, ', ')}. Fill in the fields to replace it.</p>}
      <Input value={m.address_line1} onChange={e => lh.setMailing({ address_line1: e.target.value })} placeholder="Street address" maxLength={200} className="h-8" aria-label="Address line 1" />
      <Input value={m.address_line2} onChange={e => lh.setMailing({ address_line2: e.target.value })} placeholder="Suite, floor (optional)" maxLength={200} className="h-8" aria-label="Address line 2" />
      <div className="flex gap-2">
        <Input value={m.city} onChange={e => lh.setMailing({ city: e.target.value })} placeholder="City" maxLength={100} className="h-8" aria-label="City" />
        <Input value={m.region} onChange={e => lh.setMailing({ region: e.target.value })} placeholder="State" maxLength={100} className="h-8 w-24" aria-label="State or province" />
      </div>
      <div className="flex gap-2">
        <Input value={m.postal_code} onChange={e => lh.setMailing({ postal_code: e.target.value })} placeholder="Postal code" maxLength={20} className="h-8 tabular-nums" aria-label="Postal code" />
        <Input value={m.country} onChange={e => lh.setMailing({ country: e.target.value.toUpperCase() })} placeholder="US" maxLength={2} className="h-8 w-16 uppercase" aria-label="Country (two-letter code)" />
      </div>
    </div>
  )
}

/** The letterhead on its own, for the capital statement page. */
export function VehicleLetterheadDialog({ vehicleId, vehicleName, onClose, onSaved }: {
  vehicleId: string
  vehicleName: string
  onClose: () => void
  onSaved: () => void
}) {
  const lh = useVehicleLetterhead(vehicleId)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function save() {
    setBusy(true); setErr(null)
    const res = await fetch('/api/vehicles', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: vehicleId, ...lh.payload() }),
    })
    setBusy(false)
    if (!res.ok) { setErr((await res.json().catch(() => ({}))).error ?? 'Could not save letterhead'); return }
    onSaved()
  }

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{vehicleName} details</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {lh.logo === undefined ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading…</div>
          ) : !lh.available ? (
            <p className="text-sm text-muted-foreground">Per-vehicle letterheads need the 20261012120000_vehicle_letterhead.sql migration.</p>
          ) : (
            <>
              <VehicleLetterheadFields lh={lh} vehicleName={vehicleName} />
              {lh.statementBasis && (
                <div className="space-y-1.5">
                  <label htmlFor="statement-basis" className="text-xs text-muted-foreground">Default statement basis</label>
                  <p className="text-[11px] text-muted-foreground">
                    What this vehicle&rsquo;s capital account statements open on, and what the share dialog and the
                    assistant use when no basis is picked. Each statement prints its basis.
                  </p>
                  <select
                    id="statement-basis"
                    value={lh.statementBasis}
                    onChange={e => lh.setStatementBasis(e.target.value as StatementBasis)}
                    className="h-8 w-full px-2 rounded-md border border-input bg-background text-sm"
                  >
                    {STATEMENT_BASES.map(b => <option key={b} value={b}>{BASIS_LABELS[b]}</option>)}
                  </select>
                </div>
              )}
            </>
          )}
          {err && <p className="text-sm text-destructive">{err}</p>}
          <div className="flex justify-end gap-2 pt-1">
            {/* The logo has already saved when picked; closing keeps it. */}
            <Button variant="outline" size="sm" onClick={onClose} disabled={busy}>Close</Button>
            <Button size="sm" onClick={save} disabled={busy || !lh.available}>{busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Save</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
