import { describe, expect, it } from 'vitest'
import { backfillStart, buildIndex, emailDomain, keepReason, parseAddressList } from './filter'
import { messageKey } from './ingest'
import { sameSecret } from './push'

const index = buildIndex({
  contactEmails: ['ceo@acme.example', 'founder@gmail.com'],
  websites: ['https://www.northwind.example/about', 'gmail.com'],
  authorizedSenders: ['admin@fundadmin.example'],
  memberEmails: ['partner@fund.example', 'analyst@fund.example'],
})

describe('mailbox filter', () => {
  it('parses address lists', () => {
    expect(parseAddressList('"Jane Doe" <Jane@Acme.example>, bob@northwind.example')).toEqual(['jane@acme.example', 'bob@northwind.example'])
    expect(parseAddressList(null)).toEqual([])
    expect(emailDomain('x@Sub.Acme.example')).toBe('sub.acme.example')
  })

  it('builds company domains from contacts and websites, leaving out shared mail providers and the fund', () => {
    expect(Array.from(index.domains).sort()).toEqual(['acme.example', 'northwind.example'])
    expect(index.ownDomains.has('fund.example')).toBe(true)
  })

  it('keeps mail with a contact, a company domain or an authorized sender', () => {
    expect(keepReason({ from: 'founder@gmail.com', to: 'partner@fund.example' }, index)).toBe('contact')
    expect(keepReason({ from: 'partner@fund.example', to: 'cfo@acme.example' }, index)).toBe('company_domain')
    expect(keepReason({ from: 'partner@fund.example', to: 'x@fund.example', cc: 'ops@mail.northwind.example' }, index)).toBe('company_domain')
    expect(keepReason({ from: 'admin@fundadmin.example', to: 'partner@fund.example' }, index)).toBe('authorized_sender')
  })

  it('leaves everything else alone', () => {
    expect(keepReason({ from: 'partner@fund.example', to: 'analyst@fund.example' }, index)).toBeNull()
    expect(keepReason({ from: 'friend@gmail.com', to: 'partner@fund.example' }, index)).toBeNull()
    expect(keepReason({ from: 'news@notacme.example', to: 'partner@fund.example' }, index)).toBeNull()
    // An authorized sender only counts as the sender.
    expect(keepReason({ from: 'partner@fund.example', to: 'admin@fundadmin.example' }, index)).toBeNull()
  })

  it('backfills 1 to 24 months', () => {
    const now = new Date('2026-12-09T12:00:00Z')
    expect(backfillStart(3, now)).toBe('2026-09-09')
    expect(backfillStart(0, now)).toBe('2026-11-09')
    expect(backfillStart(99, now)).toBe('2024-12-09')
  })

  it('takes a message by its Message-ID, else the provider id', () => {
    expect(messageKey({ provider: 'gmail' }, '<ABC@mail.example>', '123')).toBe('abc@mail.example')
    expect(messageKey({ provider: 'outlook' }, null, 'AAMk')).toBe('outlook:AAMk')
  })

  it('compares push secrets exactly', () => {
    expect(sameSecret('s3cret', 's3cret')).toBe(true)
    expect(sameSecret('s3cret', 's3cre')).toBe(false)
    expect(sameSecret(null, 's3cret')).toBe(false)
    expect(sameSecret('', '')).toBe(false)
  })
})
