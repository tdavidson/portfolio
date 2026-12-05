import { describe, it, expect } from 'vitest'
import {
  decimalString, normalizeDecimal, fromBaseUnits, decimalSum, decimalSub, isZero, normalizeAddress, tokenKey,
  zerionLegs, zerionPositions, bitcoinLegs, csvLegs, imitates, spamReason, suggestClassification,
} from './normalize'
import type { NormalizedLeg } from './types'

// Invented addresses only: none of these is anyone's wallet.
const ME = '0xAAAA000000000000000000000000000000001111'
const OTHER = '0xbbbb000000000000000000000000000000002222'
const LOOKALIKE = '0xaaaa999999999999999999999999999999991111'
const USDC = '0xcccc000000000000000000000000000000003333'

describe('decimal helpers', () => {
  it('reads decimal strings exactly and refuses exponents', () => {
    expect(decimalString('007.500')).toBe('7.5')
    expect(decimalString(12.25)).toBe('12.25')
    expect(decimalString('1e18')).toBeNull()
    expect(decimalString(1e21)).toBeNull()
    expect(decimalString('1,000')).toBeNull()
    expect(normalizeDecimal('-0.000')).toBe('0')
  })

  it('converts base units without losing 18-decimal precision', () => {
    expect(fromBaseUnits('1234500', 6)).toBe('1.2345')
    expect(fromBaseUnits('1', 18)).toBe('0.000000000000000001')
    expect(fromBaseUnits(BigInt('123456789012345678901234567'), 18)).toBe('123456789.012345678901234567')
    expect(fromBaseUnits('-250', 2)).toBe('-2.5')
  })

  it('adds and subtracts exactly', () => {
    expect(decimalSum(['0.1', '0.2'])).toBe('0.3')
    expect(decimalSum(['1.000000000000000001', '-1'])).toBe('0.000000000000000001')
    expect(decimalSum([])).toBe('0')
    expect(decimalSub('5', '7.25')).toBe('-2.25')
    expect(isZero('0.000')).toBe(true)
    expect(isZero('0.001')).toBe(false)
  })

  it('lowercases EVM addresses only', () => {
    expect(normalizeAddress(ME)).toBe(ME.toLowerCase())
    expect(normalizeAddress('So1anaCaseMatters111')).toBe('So1anaCaseMatters111')
    expect(tokenKey('base', null)).toBe('base:native')
    expect(tokenKey('base', USDC.toUpperCase().replace('0X', '0x'))).toBe(`base:${USDC}`)
  })
})

function zerionTx(over: Record<string, unknown> = {}, transfers: unknown[] = []) {
  return {
    id: 'tx-1',
    attributes: {
      operation_type: 'receive', hash: '0xhash1', mined_at_block: 100, mined_at: '2026-01-02T03:04:05Z',
      sent_from: OTHER, sent_to: ME, status: 'confirmed', transfers,
      fee: { fungible_info: { symbol: 'ETH', implementations: [{ chain_id: 'ethereum', address: null, decimals: 18 }] }, quantity: { int: '21000000000000', decimals: 18 }, value: 0.05, price: 2500 },
      flags: { is_trash: false },
      ...over,
    },
    relationships: { chain: { data: { id: 'ethereum' } } },
  }
}
const usdcIn = (int: string, extra: Record<string, unknown> = {}) => ({
  fungible_info: { id: 'usdc', symbol: 'USDC', name: 'USD Coin', implementations: [{ chain_id: 'ethereum', address: USDC, decimals: 6 }], flags: { verified: true } },
  direction: 'in', quantity: { int, decimals: 6 }, value: Number(int) / 1e6, price: 1, sender: OTHER, recipient: ME, ...extra,
})

describe('zerionLegs', () => {
  it('turns a transfer in into one leg and charges no fee to the receiver', () => {
    const legs = zerionLegs(zerionTx({}, [usdcIn('10000000')]), ME)
    expect(legs).toHaveLength(1)
    expect(legs[0]).toMatchObject({ direction: 'in', units: '10', valueUsd: 10, counterparty: OTHER, isFee: false, chain: 'ethereum' })
    expect(legs[0].token.key).toBe(`ethereum:${USDC}`)
    expect(legs[0].dedupKey).toBe(`0xhash1:in:ethereum:${USDC}:10`)
  })

  it('adds the fee when this wallet sent the transaction', () => {
    const out = { ...usdcIn('5000000'), direction: 'out', sender: ME, recipient: OTHER }
    const legs = zerionLegs(zerionTx({ sent_from: ME, operation_type: 'send' }, [out]), ME)
    expect(legs.map(l => [l.direction, l.isFee, l.units])).toEqual([['out', false, '5'], ['out', true, '0.000021']])
    expect(legs[1].token.key).toBe('ethereum:native')
  })

  it('keeps the fee of a failed transaction but none of its transfers', () => {
    const legs = zerionLegs(zerionTx({ status: 'failed', sent_from: ME }, [usdcIn('1')]), ME)
    expect(legs).toHaveLength(1)
    expect(legs[0].isFee).toBe(true)
  })

  it('skips NFTs and self transfers, and keys repeated identical legs apart', () => {
    const nft = { nft_info: { name: 'x' }, direction: 'in', quantity: { int: '1', decimals: 0 } }
    const self = { ...usdcIn('1000000'), direction: 'self' }
    const legs = zerionLegs(zerionTx({}, [nft, self, usdcIn('1000000'), usdcIn('1000000')]), ME)
    expect(legs.map(l => l.dedupKey)).toEqual([`0xhash1:in:ethereum:${USDC}:1`, `0xhash1:in:ethereum:${USDC}:1#2`])
  })

  it('marks a provider-flagged transaction as trash', () => {
    const legs = zerionLegs(zerionTx({ flags: { is_trash: true } }, [usdcIn('1')]), ME)
    expect(legs[0].providerTrash).toBe(true)
  })
})

describe('zerionPositions', () => {
  it('keeps wallet and protocol positions apart and drops trash', () => {
    const pos = (type: string, protocol: string | null, trash = false) => ({
      attributes: {
        position_type: type, protocol, name: 'Vault', quantity: { int: '2500000', decimals: 6 }, value: 2.5, price: 1,
        fungible_info: { symbol: 'USDC', implementations: [{ chain_id: 'base', address: USDC, decimals: 6 }] }, flags: { is_trash: trash },
      },
      relationships: { chain: { data: { id: 'base' } } },
    })
    const out = zerionPositions({ data: [pos('wallet', null), pos('deposit', 'ExampleLend'), pos('wallet', null, true)] })
    expect(out.map(p => p.positionKey)).toEqual(['wallet', 'deposit:ExampleLend:Vault'])
    expect(out[0].units).toBe('2.5')
  })
})

describe('bitcoinLegs', () => {
  const ADDR = 'bc1qexampleaddress000000000000000000000'
  const ELSE = 'bc1qsomeoneelse0000000000000000000000000'
  const tx = (vin: unknown[], vout: unknown[], fee = 500) => ({ txid: 'btctx1', fee, status: { confirmed: true, block_height: 800000, block_time: 1_700_000_000 }, vin, vout })

  it('records what was received', () => {
    const legs = bitcoinLegs(tx([{ prevout: { scriptpubkey_address: ELSE, value: 200_000 } }], [{ scriptpubkey_address: ADDR, value: 150_000 }]), ADDR)
    expect(legs).toEqual([expect.objectContaining({ direction: 'in', units: '0.0015', counterparty: ELSE })])
  })

  it('splits a send into what left less change, and the fee', () => {
    const legs = bitcoinLegs(tx(
      [{ prevout: { scriptpubkey_address: ADDR, value: 1_000_000 } }],
      [{ scriptpubkey_address: ELSE, value: 600_000 }, { scriptpubkey_address: ADDR, value: 399_500 }],
    ), ADDR)
    expect(legs.map(l => [l.direction, l.isFee, l.units])).toEqual([['out', false, '0.006'], ['out', true, '0.000005']])
    expect(decimalSum(legs.map(l => l.units))).toBe('0.006005')
  })

  it('ignores an unconfirmed transaction', () => {
    expect(bitcoinLegs({ txid: 'x', status: { confirmed: false } }, ADDR)).toEqual([])
  })
})

describe('csvLegs', () => {
  it('reads signed amounts and a direction column', () => {
    const r = csvLegs('Date,Asset,Amount,Type,USD Value\n2026-03-01,btc,0.5,buy,"$30,000"\n2026-03-02,ETH,-2,,\n2026-03-03,SOL,1,withdraw,', { chain: 'exchange', exchange: 'ExampleX' })
    expect(typeof r).toBe('object')
    if (typeof r === 'string') return
    expect(r.skipped).toEqual([])
    expect(r.legs.map(l => [l.token.key, l.direction, l.units, l.valueUsd])).toEqual([
      ['examplex:BTC', 'in', '0.5', 30000],
      ['examplex:ETH', 'out', '2', null],
      ['examplex:SOL', 'out', '1', null],
    ])
  })

  it('names the missing column and skips bad lines with a reason', () => {
    expect(csvLegs('date,amount\n2026-01-01,1', { chain: 'ethereum' })).toMatch(/token column/)
    const r = csvLegs('date,token,amount\nnot a date,USDC,1\n2026-01-01,USDC,abc\n2026-01-01,USDC,3', { chain: 'ethereum' })
    if (typeof r === 'string') throw new Error(r)
    expect(r.legs).toHaveLength(1)
    expect(r.skipped.map(s => s.line)).toEqual([2, 3])
  })

  it('keys identical rows apart so both are kept', () => {
    const r = csvLegs('date,token,amount\n2026-01-01,USDC,1\n2026-01-01,USDC,1', { chain: 'ethereum' })
    if (typeof r === 'string') throw new Error(r)
    expect(new Set(r.legs.map(l => l.dedupKey)).size).toBe(2)
  })
})

describe('spam and classification', () => {
  const leg = (over: Partial<NormalizedLeg> = {}): NormalizedLeg => ({
    dedupKey: 'k', txHash: null, blockHeight: null, txnAt: '2026-01-01T00:00:00Z', chain: 'ethereum',
    token: { key: 'ethereum:native', chain: 'ethereum', contractAddress: null, symbol: 'ETH', name: null, decimals: 18, providerId: null, verified: true, trash: false },
    direction: 'in', units: '1', valueUsd: 2500, priceUsd: 2500, isFee: false, counterparty: OTHER, operation: null, providerTrash: false, ...over,
  })
  const ctx = { ownAddresses: [ME], knownCounterparties: [OTHER] }

  it('spots a look-alike of an address the fund uses', () => {
    expect(imitates(LOOKALIKE, ME)).toBe(true)
    expect(imitates(ME, ME)).toBe(false)
    expect(imitates(OTHER, ME)).toBe(false)
    expect(spamReason(leg({ counterparty: LOOKALIKE, units: '0' }), ctx)).toBe('address_poisoning')
  })

  it('flags provider trash, zero value and dust from strangers, in that order', () => {
    expect(spamReason(leg({ providerTrash: true }), ctx)).toBe('provider_trash')
    expect(spamReason(leg({ units: '0' }), ctx)).toBe('zero_value')
    const stranger = '0xdddd000000000000000000000000000000004444'
    expect(spamReason(leg({ counterparty: stranger, valueUsd: 0.01 }), ctx)).toBe('dust_unknown_sender')
    expect(spamReason(leg({ valueUsd: 0.01 }), ctx)).toBeNull()
    expect(spamReason(leg({ isFee: true, units: '0' }), ctx)).toBeNull()
  })

  it('suggests only what the data shows', () => {
    expect(suggestClassification(leg(), 'zero_value', [ME])).toBe('spam')
    expect(suggestClassification(leg({ isFee: true }), null, [ME])).toBe('fee')
    expect(suggestClassification(leg({ counterparty: ME }), null, [ME])).toBe('transfer_internal')
    expect(suggestClassification(leg({ operation: 'trade' }), null, [ME])).toBe('swap')
    expect(suggestClassification(leg(), null, [ME])).toBe('unclassified')
  })
})
