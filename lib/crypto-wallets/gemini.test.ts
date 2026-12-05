import { describe, it, expect } from 'vitest'
import { createHmac } from 'crypto'
import { geminiHeaders, geminiHistory, geminiPositionsNow, splitSymbol, tradeLegs, transferLegs, type GeminiFetch } from './gemini'

// Invented keys, ids and amounts only.
describe('geminiHeaders', () => {
  it('signs the base64 payload with HMAC-SHA384 of the secret', () => {
    const h = geminiHeaders('/v1/balances', { account: 'primary' }, 'key-1', 'secret-1', 123)
    const payload = Buffer.from(JSON.stringify({ request: '/v1/balances', nonce: 123, account: 'primary' })).toString('base64')
    expect(h['X-GEMINI-PAYLOAD']).toBe(payload)
    expect(h['X-GEMINI-SIGNATURE']).toBe(createHmac('sha384', 'secret-1').update(payload).digest('hex'))
    expect(h['X-GEMINI-APIKEY']).toBe('key-1')
  })
})

describe('splitSymbol', () => {
  it('reads the longest quote first', () => {
    expect(splitSymbol('btcusd')).toEqual({ base: 'BTC', quote: 'USD' })
    expect(splitSymbol('ethgusd')).toEqual({ base: 'ETH', quote: 'GUSD' })
    expect(splitSymbol('ethbtc')).toEqual({ base: 'ETH', quote: 'BTC' })
    expect(splitSymbol('usd')).toBeNull()
  })
})

describe('tradeLegs', () => {
  it('a buy against USD is one row valued at the cash paid, fee included', () => {
    const legs = tradeLegs({ tid: 1, symbol: 'btcusd', type: 'Buy', amount: '0.5', price: '20000', fee_currency: 'USD', fee_amount: '10', timestampms: 1_700_000_000_000 })
    expect(legs).toHaveLength(1)
    expect(legs[0]).toMatchObject({ direction: 'in', units: '0.5', valueUsd: 10_010, operation: 'trade_buy', chain: 'gemini' })
    expect(legs[0].token.key).toBe('gemini:BTC')
  })
  it('a sale against USD is valued after its fee', () => {
    const [l] = tradeLegs({ tid: 2, symbol: 'ethusd', type: 'Sell', amount: '2', price: '1000', fee_currency: 'USD', fee_amount: '5', timestampms: 1_700_000_000_000 })
    expect(l).toMatchObject({ direction: 'out', valueUsd: 1995, operation: 'trade_sell' })
  })
  it('crypto for crypto is a swap of two rows, with a token fee as its own row', () => {
    const legs = tradeLegs({ tid: 3, symbol: 'ethbtc', type: 'Buy', amount: '10', price: '0.05', fee_currency: 'BTC', fee_amount: '0.001', timestampms: 1_700_000_000_000 })
    expect(legs.map(l => [l.token.symbol, l.direction, l.operation, l.isFee])).toEqual([
      ['ETH', 'in', 'trade_buy', false], ['BTC', 'out', 'trade', false], ['BTC', 'out', 'fee', true],
    ])
    expect(new Set(legs.map(l => l.txHash)).size).toBe(1)
  })
})

describe('transferLegs', () => {
  it('reads deposits, withdrawals and rewards, and skips fiat and pending ones', () => {
    expect(transferLegs({ eid: 1, type: 'Deposit', status: 'Complete', currency: 'ETH', amount: '1', timestampms: 1 })[0]).toMatchObject({ direction: 'in', operation: 'receive' })
    expect(transferLegs({ eid: 2, type: 'Reward', status: 'Complete', currency: 'ETH', amount: '0.01', timestampms: 1 })[0]).toMatchObject({ direction: 'in', operation: 'reward' })
    const w = transferLegs({ eid: 3, type: 'Withdrawal', status: 'Complete', currency: 'BTC', amount: '0.1', feeAmount: '0.0001', feeCurrency: 'BTC', destination: 'bc1qexampleexampleexample', timestampms: 1 })
    expect(w.map(l => [l.direction, l.isFee])).toEqual([['out', false], ['out', true]])
    expect(transferLegs({ eid: 4, type: 'Deposit', status: 'Complete', currency: 'USD', amount: '100', timestampms: 1 })).toEqual([])
    expect(transferLegs({ eid: 5, type: 'Deposit', status: 'Pending', currency: 'ETH', amount: '1', timestampms: 1 })).toEqual([])
  })
})

function fake(pages: Record<string, unknown[][]>, seen: string[]): GeminiFetch {
  const at: Record<string, number> = {}
  return async (url, init) => {
    const path = new URL(url).pathname
    seen.push(`${path} ${Buffer.from(init.headers['X-GEMINI-PAYLOAD'], 'base64').toString()}`)
    const i = at[path] ?? 0
    at[path] = i + 1
    return { ok: true, status: 200, json: async () => pages[path]?.[i] ?? [] }
  }
}

describe('geminiHistory', () => {
  it('reads trades then transfers from the stored timestamps, and carries on from the newest plus one', async () => {
    const seen: string[] = []
    const r = await geminiHistory({
      creds: { key: 'k', secret: 's' }, state: { trades: 1000, transfers: 2000 }, sleep: async () => {},
      fetchImpl: fake({
        '/v1/mytrades': [[{ tid: 9, symbol: 'btcusd', type: 'Buy', amount: '1', price: '10', timestampms: 1500 }]],
        '/v2/transfers': [[{ eid: 7, type: 'Deposit', status: 'Complete', currency: 'ETH', amount: '1', timestampms: 2500 }]],
      }, seen),
    })
    expect(r.complete).toBe(true)
    expect(r.legs).toHaveLength(2)
    expect(r.state).toEqual({ trades: 1501, transfers: 2501 })
    expect(seen[0]).toContain('"timestamp":1000')
    expect(seen[1]).toContain('"timestamp":2000')
  })

  it('stops at the page bound and says the history is not finished', async () => {
    const full = Array.from({ length: 500 }, (_, i) => ({ tid: i + 1, symbol: 'btcusd', type: 'Buy', amount: '1', price: '1', timestampms: 10 + i }))
    const r = await geminiHistory({ creds: { key: 'k', secret: 's' }, state: null, maxPages: 1, sleep: async () => {}, fetchImpl: fake({ '/v1/mytrades': [full] }, []) })
    expect(r.complete).toBe(false)
    expect(r.state.trades).toBe(510)
  })
})

describe('geminiPositionsNow', () => {
  it('keeps crypto balances and leaves fiat out', async () => {
    const pos = await geminiPositionsNow({ creds: { key: 'k', secret: 's' }, fetchImpl: fake({ '/v1/balances': [[{ currency: 'BTC', amount: '1.5' }, { currency: 'USD', amount: '100' }, { currency: 'ETH', amount: '0' }]] }, []) })
    expect(pos.map(p => [p.token.symbol, p.units])).toEqual([['BTC', '1.5']])
  })
})
