import { describe, expect, it } from 'vitest'
import { newsPrompt, normaliseUrl, parseNewsItems, websiteHost, weeklyHighlights } from './news'

describe('company news', () => {
  it('reads a website host', () => {
    expect(websiteHost('https://www.acme.example/about')).toBe('acme.example')
    expect(websiteHost('acme.example')).toBe('acme.example')
    expect(websiteHost('not a url at all')).toBeNull()
  })

  it('normalises source addresses so one article is stored once', () => {
    expect(normaliseUrl('https://news.example/a/?utm_source=x&id=2#top')).toBe('https://news.example/a?id=2')
    expect(normaliseUrl('https://news.example/')).toBe('https://news.example/')
    expect(normaliseUrl('ftp://news.example/a')).toBeNull()
    expect(normaliseUrl('nonsense')).toBeNull()
  })

  it('keeps sourced, dated items in the window and drops the rest', () => {
    const text = JSON.stringify({ items: [
      { title: 'Acme raises a Series A', summary: 'Led by Northwind.', url: 'https://news.example/acme-a?utm_medium=x', publisher: 'News', published_on: '2026-11-20', topic: 'funding', importance: 3 },
      { title: 'Duplicate', url: 'https://news.example/acme-a', published_on: '2026-11-21', topic: 'funding' },
      { title: 'Too old', url: 'https://news.example/old', published_on: '2026-01-01', topic: 'product' },
      { title: 'No source', published_on: '2026-11-22' },
      { title: 'Undated but cited', url: 'https://blog.example/post', topic: 'nonsense', importance: 9 },
      { title: 'Undated, not cited', url: 'https://blog.example/other' },
    ] })
    const items = parseNewsItems(text, { since: '2026-11-01', today: '2026-12-01', citations: [{ url: 'https://blog.example/post' }] })
    expect(items.map(i => i.title)).toEqual(['Acme raises a Series A', 'Undated but cited'])
    expect(items[0]).toMatchObject({ url: 'https://news.example/acme-a', topic: 'funding', importance: 3, publishedOn: '2026-11-20' })
    expect(items[1]).toMatchObject({ topic: 'other', importance: 2, publishedOn: null })
  })

  it('returns nothing for an answer that is not JSON', () => {
    expect(parseNewsItems('I could not find anything.', { since: '2026-11-01', today: '2026-12-01' })).toEqual([])
  })

  it('picks one highlight per company, most important first', () => {
    const items = [
      { companyId: 'a', importance: 2 as const, publishedOn: '2026-11-20', foundAt: '2026-11-21', title: 'a2' },
      { companyId: 'a', importance: 3 as const, publishedOn: '2026-11-10', foundAt: '2026-11-21', title: 'a3' },
      { companyId: 'b', importance: 2 as const, publishedOn: '2026-11-25', foundAt: '2026-11-26', title: 'b2' },
    ]
    expect(weeklyHighlights(items).map(i => i.title)).toEqual(['a3', 'b2'])
  })

  it('asks for the window and skips known addresses', () => {
    const p = newsPrompt({ name: 'Acme', website: 'acme.example', since: '2026-11-01', today: '2026-12-01', known: ['https://news.example/a'] })
    expect(p).toContain('between 2026-11-01 and 2026-12-01')
    expect(p).toContain('https://news.example/a')
  })
})
