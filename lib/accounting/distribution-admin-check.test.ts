import { describe, expect, it } from 'vitest'
import { adminRowsFromCsv, cleanAdminRows, compareAdminDistribution, readAmount, type ExpectedDistribution } from './distribution-admin-check'

const partners = [
  { id: 'lp-a', name: 'Acme Partners LP' },
  { id: 'lp-b', name: 'Northwind Trust' },
  { id: 'gp', name: 'Example GP LLC' },
]

const expected = (over: Partial<ExpectedDistribution> = {}): ExpectedDistribution => ({
  against: { kind: 'declared', distributionId: 'd1', date: '2026-09-30', description: null },
  splitMethod: 'waterfall',
  lines: [
    { lpEntityId: 'lp-a', name: 'Acme Partners LP', amount: 60_000, breakdown: { returnOfCapital: 50_000, preferred: 5_000, profit: 5_000 } },
    { lpEntityId: 'lp-b', name: 'Northwind Trust', amount: 30_000, breakdown: { returnOfCapital: 25_000, preferred: 2_500, profit: 2_500 } },
  ],
  carryLines: [{ lpEntityId: 'gp', name: 'Example GP LLC', amount: 10_000 }],
  carryFree: [],
  terms: { kind: 'european', carryRate: 0.2, prefRate: 0.08 },
  ...over,
})

const run = (csv: string, exp = expected()) => {
  const rows = adminRowsFromCsv(csv)
  if (typeof rows === 'string') throw new Error(rows)
  return compareAdminDistribution({ rows, expected: exp, partners, links: [], now: new Date('2026-10-05T00:00:00Z') })
}

describe('reading the administrator\'s file', () => {
  it('reads amounts written the way administrators write them', () => {
    expect(readAmount('$1,250.50')).toBe(1250.5)
    expect(readAmount('(400.00)')).toBe(-400)
    expect(readAmount('-')).toBeUndefined()
  })

  it('maps common headers and skips the total row', () => {
    const rows = adminRowsFromCsv('Investor Name,Gross Distribution,Carried Interest\nAcme Partners LP,"60,000.00",\nTotal,"60,000.00",')
    expect(rows).toEqual([{ name: 'Acme Partners LP', externalId: 'Acme Partners LP', amount: 60_000 }])
  })

  it('says what is missing', () => {
    expect(adminRowsFromCsv('Foo,Bar\n1,2')).toMatch(/partner column/)
    expect(adminRowsFromCsv('Partner,Notes\nAcme,x')).toMatch(/amount column/)
    expect(cleanAdminRows([{ name: 'Acme' }])).toMatch(/amount, net or carry/)
  })
})

describe('comparing it with the books', () => {
  it('ties out when every partner agrees', () => {
    const c = run('Partner,Gross,Carry,Return of capital,Preferred,Profit\nAcme Partners LP,60000,,50000,5000,5000\nNorthwind Trust,30000,,25000,2500,2500\nExample GP LLC,,10000,,,')
    expect(c.tiesOut).toBe(true)
    expect(c.findings).toEqual([])
    expect(c.adminTotal).toBe(100_000)
  })

  it('names a shift between the LPs and the carry as a carry-terms question', () => {
    const c = run('Partner,Gross,Carry\nAcme Partners LP,58000,\nNorthwind Trust,29000,\nExample GP LLC,,13000')
    expect(c.tiesOut).toBe(false)
    expect(c.findings.some(f => f.field === 'total')).toBe(false)
    const carry = c.findings.find(f => f.field === 'carry')!
    expect(carry.difference).toBe(3_000)
    expect(carry.causes?.[0].text).toMatch(/moved between the LPs and the GP's carry.*20%.*8%/)
  })

  it('spots a different total split the same way', () => {
    const c = run('Partner,Gross,Carry\nAcme Partners LP,54000,\nNorthwind Trust,27000,\nExample GP LLC,,10000')
    expect(c.findings[0].field).toBe('total')
    const a = c.findings.find(f => f.lpEntityId === 'lp-a')!
    expect(a.causes?.some(x => /90% of what the books give/.test(x.text))).toBe(true)
  })

  it('flags partners missing from the file and names it can\'t place', () => {
    const c = run('Partner,Gross,Carry\nAcme Partners LP,60000,\nSomeone Else,30000,\nExample GP LLC,,10000')
    expect(c.findings.find(f => f.partner === 'Northwind Trust')?.message).toMatch(/not in the administrator's file/)
    expect(c.findings.find(f => f.partner === 'Someone Else')?.message).toMatch(/no partner in the app matches/)
    expect(c.counts.error).toBe(2)
  })

  it('treats a character-only difference as a warning about the notice, not the wire', () => {
    const c = run('Partner,Gross,Carry,Return of capital,Preferred,Profit\nAcme Partners LP,60000,,55000,0,5000\nNorthwind Trust,30000,,,,\nExample GP LLC,,10000,,,')
    expect(c.counts).toEqual({ error: 0, warning: 2, info: 0 })
    expect(c.findings[0].causes?.[0].text).toMatch(/not the wire/)
  })

  it('reads a short line for a carry-free partner as carry taken from it', () => {
    const c = run('Partner,Gross,Carry\nAcme Partners LP,60000,\nNorthwind Trust,28000,\nExample GP LLC,,10000', expected({ carryFree: ['lp-b'] }))
    const b = c.findings.find(f => f.lpEntityId === 'lp-b')!
    expect(b.causes?.some(x => /no carried interest/.test(x.text))).toBe(true)
  })

  it('compares a net-only file with the books net of deductions', () => {
    const exp = expected({ lines: [{ lpEntityId: 'lp-a', name: 'Acme Partners LP', amount: 60_000, deductions: 1_000 }], carryLines: [] })
    const c = run('Partner,Net\nAcme Partners LP,59000', exp)
    expect(c.findings.filter(f => f.field !== 'total')).toEqual([])
    expect(c.findings[0]).toMatchObject({ field: 'total', severity: 'warning' })
  })
})
