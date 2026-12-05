import { describe, expect, it } from 'vitest'
import { statementLines } from './statement'

const row = (token_id: string, symbol: string, direction: 'in' | 'out', units: string, txn_date: string) => ({ token_id, symbol, direction, units, txn_date })

describe('statementLines', () => {
  it('splits opening from the period and puts the chain reading beside the closing units', () => {
    const lines = statementLines([
      row('t1', 'AAA', 'in', '10', '2026-01-05'),
      row('t1', 'AAA', 'out', '2.5', '2026-02-10'),
      row('t1', 'AAA', 'in', '1', '2026-02-20'),
      row('t2', 'BBB', 'in', '100', '2026-02-01'),
    ], '2026-02-01', [
      { token_id: 't1', units: '8.5', as_of_date: '2026-02-28' },
      { token_id: 't2', units: '90', as_of_date: '2026-02-28' },
    ])
    expect(lines).toEqual([
      { tokenId: 't1', symbol: 'AAA', opening: '10', in: '1', out: '2.5', closing: '8.5', chainUnits: '8.5', chainAsOf: '2026-02-28', difference: null, movements: 2 },
      { tokenId: 't2', symbol: 'BBB', opening: '0', in: '100', out: '0', closing: '100', chainUnits: '90', chainAsOf: '2026-02-28', difference: '10', movements: 1 },
    ])
  })

  it('shows a token only the chain reports, and leaves out one with nothing at all', () => {
    const lines = statementLines([
      row('t1', 'AAA', 'in', '1', '2026-01-01'),
      row('t1', 'AAA', 'out', '1', '2026-01-02'),
    ], '2026-02-01', [{ token_id: 't3', units: '5', as_of_date: '2026-02-15' }])
    expect(lines.map(l => [l.tokenId, l.closing, l.difference])).toEqual([['t3', '0', '-5']])
  })
})
