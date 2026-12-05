// Pure metadata for the WALLET tools: wallet accounts (on-chain addresses and exchange accounts),
// their ledger of token movements, tokens and the fund's asset groups. NO server imports. Handlers
// live in wallet-tools.ts; the rules in lib/crypto-wallets/service.ts, the same code the
// /api/crypto routes call.
//
//   crypto_wallets              → the wallet accounts the caller can see, with sync state and rows to classify
//   crypto_wallet_save          → add a wallet account, or change one (label, entity, provider, sync, active)
//   crypto_wallet_sync          → read a wallet's new history from its provider now
//   crypto_wallet_import_csv    → import a CSV of movements (exchange accounts, chains without a provider)
//   crypto_wallet_ledger        → the ledger: one row per token movement, newest first
//   crypto_wallet_classify      → classify rows, set them aside, bring them back, or note them
//   crypto_tokens               → tokens held, with ledger units, the chain's last reading, holding and group
//   crypto_token_update         → map a token to a holding and a group, set its valuation, or set it aside
//   crypto_asset_groups         → the fund's asset groups
//   crypto_asset_group_save     → create, rename or remove an asset group
//   crypto_composition          → what the token portfolio is made of, by token, group, holding, wallet or chain
//   crypto_wallet_settings      → whether a history key is set; save or clear it (admins)

import type { AgentToolMeta } from '@/lib/accounting/agent-tools-manifest'
import { CLASSIFICATIONS, ONCHAIN_CHAINS, TOKEN_STATUSES, TOKEN_VALUATIONS, WALLET_KINDS, WALLET_PROVIDERS } from '@/lib/crypto-wallets/types'

const BASE = { domain: 'portfolio' as const, accessFeature: 'investments' as const }
const WALLET_ID = { type: 'string', description: 'The wallet\'s id (crypto_wallets lists them).' }
const DATE = { type: 'string', description: 'YYYY-MM-DD' }

export const WALLET_TOOL_MANIFEST: AgentToolMeta[] = [
  {
    name: 'crypto_wallets',
    description:
      'The fund\'s wallet accounts the caller can see: on-chain addresses and exchange accounts, each belonging to one entity. ' +
      'For each: chain, address, label, history provider (zerion for EVM chains and Solana, bitcoin, csv, manual), whether it ' +
      'syncs daily, when it last synced and any error, whether its whole history has been read, and how many ledger rows are ' +
      'still unclassified or set aside as spam. Wallets attached to a single digital-asset holding (the older model) show holdingId.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { include_inactive: { type: 'boolean', description: 'Include wallets switched off.' } },
    },
  },
  {
    name: 'crypto_wallet_save',
    description:
      'Add a wallet account, or change one (pass id). A new wallet needs vehicle (the entity whose wallet it is), chain and address. ' +
      `On-chain chains: ${ONCHAIN_CHAINS.join(', ')} (evm = one address across every EVM chain). An exchange account has kind exchange, ` +
      'the exchange\'s name as chain and an account name or number as address, and imports its history from CSV. The provider ' +
      'defaults to zerion for EVM and Solana, bitcoin for Bitcoin and csv for exchanges. history_from limits how far back history is ' +
      'read. active: false switches a wallet off (its ledger stays). Wallet addresses are public, but say back only what the person gave.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'The wallet to change. Omit to add one.' },
        vehicle: { type: 'string', description: 'The entity (vehicle name) whose wallet this is.' },
        kind: { type: 'string', enum: [...WALLET_KINDS] },
        chain: { type: 'string', description: 'An on-chain chain, or the exchange\'s name for an exchange account.' },
        address: { type: 'string', description: 'The public address (never a private key or seed phrase), or the exchange account\'s name.' },
        label: { type: 'string' },
        provider: { type: 'string', enum: [...WALLET_PROVIDERS] },
        sync_enabled: { type: 'boolean', description: 'Read new history every day.' },
        history_from: { ...DATE, description: 'Read history from this date (YYYY-MM-DD). Omit for all of it.' },
        active: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_wallet_sync',
    description:
      'Read a wallet\'s new history from its provider now and add it to the ledger; once the whole history is read, also store ' +
      'today\'s positions (balances, staked and deposited positions). A long first history is read a few pages per call: call ' +
      'again while complete is false. Re-reading never duplicates a row or changes a classification. Incoming dust from strangers, ' +
      'zero-value transfers, provider-flagged spam and look-alike (address-poisoning) senders are set aside as spam.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, required: ['wallet_id'], properties: { wallet_id: WALLET_ID } },
  },
  {
    name: 'crypto_wallet_import_csv',
    description:
      'Import a CSV of token movements into a wallet: an exchange account\'s statement, or any chain without a provider. The header ' +
      'needs date, units (or amount) and token (or symbol); optional: direction (in/out, or signed units), tx_hash, contract, chain, ' +
      'value_usd, counterparty, fee, note. Rows already imported are skipped. Returns how many were added and any rows it could not read.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['wallet_id', 'csv'],
      properties: { wallet_id: WALLET_ID, csv: { type: 'string', description: 'The CSV text, header row first.' } },
    },
  },
  {
    name: 'crypto_wallet_ledger',
    description:
      'A wallet ledger, like a bank statement: one row per token movement in or out, newest first, with date, token, units (exact ' +
      'decimal strings), USD value at the time where the provider gives one, the other address, the provider\'s operation (send, ' +
      'receive, trade, ...), classification and status (unmatched, posted, ignored). Rows set aside as spam carry the reason and are ' +
      'left out unless include_spam. Omit wallet_id for every wallet the caller sees. Pages with offset.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        wallet_id: WALLET_ID,
        from: DATE, to: DATE,
        status: { type: 'string', enum: ['unmatched', 'posted', 'ignored'] },
        classification: { type: 'string', enum: [...CLASSIFICATIONS] },
        token_id: { type: 'string' },
        include_spam: { type: 'boolean' },
        limit: { type: 'number', description: 'Rows per page, up to 500 (default 100).' },
        offset: { type: 'number' },
      },
    },
  },
  {
    name: 'crypto_wallet_classify',
    description:
      'Classify ledger rows (buy, sell, swap, transfer_internal between the fund\'s own wallets, transfer_external, income, fee, ' +
      'spam, other), set them aside (status ignored) or bring them back (status unmatched), or add a note. Marking spam sets a row ' +
      'aside. A posted row is part of the books and is refused. Classify only what the person says or the data shows; ask what a ' +
      'payment was for rather than guessing.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['ids'],
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Ledger row ids (up to 500).' },
        classification: { type: 'string', enum: [...CLASSIFICATIONS] },
        status: { type: 'string', enum: ['unmatched', 'ignored'] },
        note: { type: 'string' },
      },
    },
  },
  {
    name: 'crypto_tokens',
    description:
      'The tokens held across the caller\'s wallets on a date: units from the ledger (exact), what the chain or exchange last ' +
      'reported (units and its USD value), the holding each is reported under, its asset group, valuation (units, or value_only ' +
      'for positions without a clean per-token number) and status. all: true includes tokens no longer held.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { as_of: DATE, all: { type: 'boolean' }, include_spam: { type: 'boolean' } },
    },
  },
  {
    name: 'crypto_token_update',
    description:
      'Map a token to the holding it is reported under (holding_id: a digital-asset holding, or a portfolio company whose token it ' +
      'is) and to an asset group, set its valuation (units or value_only), set it aside (status ignored or spam) or note it. Applies ' +
      'to every wallet that holds the token, so it needs write on every entity. Pass null to clear a mapping.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['id'],
      properties: {
        id: { type: 'string', description: 'The token id (crypto_tokens).' },
        holding_id: { type: ['string', 'null'], description: 'The holding (company) id, from portfolio_summary or list_companies.' },
        group_id: { type: ['string', 'null'], description: 'The asset group id (crypto_asset_groups).' },
        valuation: { type: 'string', enum: [...TOKEN_VALUATIONS] },
        status: { type: 'string', enum: [...TOKEN_STATUSES] },
        notes: { type: ['string', 'null'] },
      },
    },
  },
  {
    name: 'crypto_asset_groups',
    description: 'The fund\'s asset groups for tokens (for example Majors, DeFi, Stablecoins), with how many tokens each holds.',
    scope: 'read',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'crypto_asset_group_save',
    description: 'Create an asset group (name), rename or reorder one (id with name or sort_order), or remove one (id, remove: true; its tokens become ungrouped). Use the names the person gives.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string' }, name: { type: 'string' }, sort_order: { type: 'number' }, remove: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_composition',
    description:
      'What the token portfolio is made of on a date, by token, asset group (default), holding, wallet or chain: each line\'s USD ' +
      'value and share of the total. Values are what the chain data provider reported on the wallet\'s last reading on or before ' +
      'the date; tokens it could not value are listed under unvalued.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { as_of: DATE, by: { type: 'string', enum: ['token', 'group', 'holding', 'wallet', 'chain'] } },
    },
  },
  {
    name: 'crypto_wallet_settings',
    description:
      'Whether a wallet history key (Zerion, for EVM chains and Solana) is set, and where from (settings or the deployment\'s ' +
      'ZERION_API_KEY). Pass zerion_api_key to save one, or an empty string to clear it (admins only). Prefer the deployment ' +
      'variable or the Wallets page over pasting a key into a chat.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    runsDirectly: true,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { zerion_api_key: { type: 'string', description: 'Omit to only read the status.' } },
    },
  },
]
