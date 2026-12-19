// Which mail a connected mailbox may hand over. Decided from headers alone, before a message body is
// downloaded: a message is kept only when a sender or recipient is a company contact, is on a
// portfolio company's own domain, or is an authorized sender. Mail between members only, and
// everything else, is never fetched.

/** Mail providers whose addresses say nothing about a company: never treated as a company domain. */
export const SHARED_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'fastmail.com', 'gmx.com', 'zoho.com', 'yandex.com', 'hey.com',
])

export interface PortfolioMailIndex {
  /** Company contact addresses, lowercased. */
  addresses: Set<string>
  /** Company domains (from contacts and websites), lowercased, shared mail providers left out. */
  domains: Set<string>
  /** Authorized senders' addresses, lowercased. */
  authorized: Set<string>
  /** The fund's own domains (members' addresses): never a reason to keep a message on their own. */
  ownDomains: Set<string>
}

export function emailDomain(address: string): string | null {
  const at = address.lastIndexOf('@')
  return at > 0 ? address.slice(at + 1).trim().toLowerCase() || null : null
}

/** Every address in a header value such as `"Jane Doe" <jane@acme.example>, bob@northwind.example`. */
export function parseAddressList(value: string | null | undefined): string[] {
  if (!value) return []
  const out: string[] = []
  const re = /[A-Za-z0-9._%+\-']+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g
  for (const m of value.matchAll(re)) out.push(m[0].toLowerCase())
  return Array.from(new Set(out))
}

export function buildIndex(input: {
  contactEmails: string[]
  websites: string[]
  authorizedSenders: string[]
  memberEmails: string[]
}): PortfolioMailIndex {
  const ownDomains = new Set(input.memberEmails.map(emailDomain).filter((d): d is string => !!d && !SHARED_MAIL_DOMAINS.has(d)))
  const addresses = new Set(input.contactEmails.map(e => e.trim().toLowerCase()).filter(Boolean))
  const domains = new Set<string>()
  for (const a of Array.from(addresses)) {
    const d = emailDomain(a)
    if (d && !SHARED_MAIL_DOMAINS.has(d) && !ownDomains.has(d)) domains.add(d)
  }
  for (const w of input.websites) {
    try {
      const host = new URL(/^https?:\/\//i.test(w) ? w : `https://${w}`).hostname.replace(/^www\./i, '').toLowerCase()
      if (host && !SHARED_MAIL_DOMAINS.has(host) && !ownDomains.has(host)) domains.add(host)
    } catch { /* not a website */ }
  }
  return { addresses, domains, authorized: new Set(input.authorizedSenders.map(e => e.trim().toLowerCase())), ownDomains }
}

/** A domain or one of its parents is a company domain (mail.acme.example → acme.example). */
function onCompanyDomain(domain: string, domains: Set<string>): boolean {
  const parts = domain.split('.')
  for (let i = 0; i < parts.length - 1; i++) if (domains.has(parts.slice(i).join('.'))) return true
  return false
}

export type KeepReason = 'contact' | 'company_domain' | 'authorized_sender'

/** Why a message is portfolio mail, or null to leave it alone. */
export function keepReason(headers: { from?: string | null; to?: string | null; cc?: string | null }, index: PortfolioMailIndex): KeepReason | null {
  const people = [...parseAddressList(headers.from), ...parseAddressList(headers.to), ...parseAddressList(headers.cc)]
  if (people.some(a => index.addresses.has(a))) return 'contact'
  if (people.some(a => { const d = emailDomain(a); return !!d && onCompanyDomain(d, index.domains) })) return 'company_domain'
  if (parseAddressList(headers.from).some(a => index.authorized.has(a))) return 'authorized_sender'
  return null
}

/** Backfill reach: 1 to 24 months before now. */
export function backfillStart(months: number, now = new Date()): string {
  const m = Math.min(24, Math.max(1, Math.round(months)))
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - m, now.getUTCDate()))
  return d.toISOString().slice(0, 10)
}

/**
 * The intake mailbox takes everything it receives: pitches come from people the fund has never
 * heard of, so the portfolio filter would drop exactly the mail it is for. Not mail it sent itself
 * (its Sent folder, or a copy of its own reply).
 */
export function takeForIntake(h: { from?: string | null }, conn: { email: string; mailboxAddress: string | null }, sent: boolean): boolean {
  if (sent) return false
  const own = (conn.mailboxAddress || conn.email).toLowerCase()
  return !parseAddressList(h.from).includes(own)
}
