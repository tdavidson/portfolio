import { describe, expect, it } from 'vitest'
import { decisionOf, markDecided } from './interactions'
import { approvalBlockId } from '@/lib/digest/render'

const ID = '11111111-1111-4111-8111-111111111111'

describe('Slack button presses', () => {
  it('reads Approve and Reject, and ignores Open and anything malformed', () => {
    expect(decisionOf({ type: 'block_actions', actions: [{ action_id: 'approve', value: ID }] })).toEqual({ decision: 'approve', actionId: ID })
    expect(decisionOf({ type: 'block_actions', actions: [{ action_id: 'reject', value: ID }] })).toEqual({ decision: 'reject', actionId: ID })
    expect(decisionOf({ type: 'block_actions', actions: [{ action_id: 'open' }] })).toBeNull()
    expect(decisionOf({ type: 'block_actions', actions: [{ action_id: 'approve', value: 'drop table' }] })).toBeNull()
    expect(decisionOf({ type: 'block_actions' })).toBeNull()
  })

  it('swaps only the decided change\'s buttons for the outcome', () => {
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: 'Change' } },
      { type: 'actions', block_id: approvalBlockId(ID), elements: [] },
      { type: 'actions', block_id: approvalBlockId('22222222-2222-4222-8222-222222222222'), elements: [] },
    ]
    const next = markDecided(blocks, ID, 'Approved')!
    expect(next[1]).toEqual({ type: 'context', block_id: approvalBlockId(ID), elements: [{ type: 'mrkdwn', text: 'Approved' }] })
    expect(next[2]).toBe(blocks[2])
    expect(markDecided(blocks, '33333333-3333-4333-8333-333333333333', 'x')).toBeNull()
    expect(markDecided(undefined, ID, 'x')).toBeNull()
  })
})
