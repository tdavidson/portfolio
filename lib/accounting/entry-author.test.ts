import { describe, expect, it } from 'vitest'
import { memoryAdmin } from '@/tests/helpers/memory-admin'
import { mayUnpostEntry } from './entry-author'

const seed = () => memoryAdmin({
  journal_entries: [{ id: 'e1', fund_id: 'f', book: 'actual', status: 'posted', created_by: 'creator' }],
  accounting_audit_events: [
    { fund_id: 'f', action: 'entry.post', subject_type: 'journal_entry', subject_id: 'e1', actor_id: 'poster', details: {} },
  ],
})

describe('mayUnpostEntry', () => {
  it('lets an admin unpost anyone\'s entry', async () => {
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'f', userId: 'someone', role: 'admin' }, 'e1')).toBe(true)
  })
  it('lets the member who created the entry unpost it', async () => {
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'f', userId: 'creator', role: 'member' }, 'e1')).toBe(true)
  })
  it('lets the member who posted the entry unpost it', async () => {
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'f', userId: 'poster', role: 'member' }, 'e1')).toBe(true)
  })
  it('refuses another member, and a credential with no person behind it', async () => {
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'f', userId: 'other', role: 'member' }, 'e1')).toBe(false)
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'f', userId: null, role: 'member' }, 'e1')).toBe(false)
  })
  it('does not count another fund\'s entry', async () => {
    expect(await mayUnpostEntry(seed().admin as any, { fundId: 'g', userId: 'creator', role: 'member' }, 'e1')).toBe(false)
  })
})
