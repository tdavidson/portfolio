// Wallet accounts and their ledger: the names and rules every door shares (routes, MCP tools, the
// sync worker, the page). Pure, no server imports, so the page can read the lists too.
//
// A WALLET ACCOUNT is a place tokens sit: an on-chain address, or an account at an exchange. It
// belongs to one entity (vehicle) and holds any number of tokens. Its LEDGER is every token movement
// in or out, one row per movement, like a bank statement. A TOKEN is one asset on one chain (or at
// one exchange), mapped to the holding it is reported under and to one of the fund's asset groups.
// See supabase/migrations/20261205120000_crypto_wallet_ledger.sql.

/** Where a wallet's history comes from. */
export const WALLET_PROVIDERS = ['zerion', 'bitcoin', 'csv', 'manual', 'gemini'] as const
export type WalletProvider = typeof WALLET_PROVIDERS[number]

export const WALLET_KINDS = ['onchain', 'exchange'] as const
export type WalletKind = typeof WALLET_KINDS[number]

/**
 * Chains a wallet can be added on. `evm` is one address on every EVM chain the history provider
 * covers; a named chain limits the history to that chain. An exchange account names its exchange
 * in `chain` instead (any short name).
 */
export const ONCHAIN_CHAINS = [
  'evm', 'ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche', 'binance-smart-chain',
  'solana', 'bitcoin',
] as const

/** What a ledger row was, decided by a person (or suggested on import). Drives posting in a later phase. */
export const CLASSIFICATIONS = [
  'unclassified', // not decided yet
  'buy',          // the fund bought the token with cash or stablecoins from outside the wallet
  'sell',         // the fund sold the token for cash or stablecoins
  'swap',         // one token for another inside the wallet (both legs carry this)
  'transfer_internal', // between two of the fund's own wallets: no entry, units only move
  'transfer_external', // to or from someone else, not a trade (a payment, a contribution, a refund)
  'income',       // staking reward, airdrop, interest
  'fee',          // network fee
  'spam',         // unsolicited token, dust or address poisoning: never booked
  'other',
] as const
export type Classification = typeof CLASSIFICATIONS[number]

/** unmatched = not booked yet; posted = booked (a later phase); ignored = never booked. */
export const TXN_STATUSES = ['unmatched', 'posted', 'ignored'] as const
export type TxnStatus = typeof TXN_STATUSES[number]

/** Why the import set a row aside as spam. */
export const FLAG_REASONS = ['provider_trash', 'address_poisoning', 'dust_unknown_sender', 'zero_value'] as const
export type FlagReason = typeof FLAG_REASONS[number]

export const FLAG_REASON_TEXT: Record<FlagReason, string> = {
  provider_trash: 'The history provider marks this token or transaction as spam.',
  address_poisoning: 'The other address imitates one of the fund\'s known addresses (same first and last characters). This is an address-poisoning scam: never copy an address from this transaction.',
  dust_unknown_sender: 'A tiny incoming amount from an address the fund has never dealt with.',
  zero_value: 'Moves zero units, which only a scam transaction does.',
}

/** units = carried at units × price; value_only = no clean per-token number, carried at total value. */
export const TOKEN_VALUATIONS = ['units', 'value_only'] as const
export type TokenValuation = typeof TOKEN_VALUATIONS[number]

export const TOKEN_STATUSES = ['active', 'ignored', 'spam'] as const
export type TokenStatus = typeof TOKEN_STATUSES[number]

/** A dust threshold in USD: below it an incoming amount from a stranger is set aside. */
export const DUST_USD = 0.1

/** One token movement as a provider or a CSV reports it, before it is stored. Units are decimal strings. */
export interface NormalizedLeg {
  dedupKey: string
  txHash: string | null
  blockHeight: number | null
  txnAt: string // ISO timestamp
  chain: string
  token: NormalizedToken
  direction: 'in' | 'out'
  units: string
  valueUsd: number | null
  priceUsd: number | null
  isFee: boolean
  counterparty: string | null
  operation: string | null
  /** The provider flags this transaction or token as spam. */
  providerTrash: boolean
  raw?: unknown
}

export interface NormalizedToken {
  key: string
  chain: string
  contractAddress: string | null
  symbol: string
  name: string | null
  decimals: number | null
  providerId: string | null
  verified: boolean | null
  trash: boolean
}

/** One position as a provider reports it at a moment (a balance, or a staked or locked position). */
export interface NormalizedPosition {
  token: NormalizedToken
  positionKey: string
  positionType: string
  protocol: string | null
  units: string
  valueUsd: number | null
  priceUsd: number | null
  blockHeight: number | null
}
