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
//   crypto_wallet_verify        → record or clear proof of control of a wallet
//   crypto_wallet_statement     → one wallet's period: opening, in, out, closing units per token, chain reading beside
//   crypto_stablecoin_allocations     → stablecoins held for something other than the entity's own use
//   crypto_stablecoin_allocation_save → record, change, release or remove one
//   crypto_composition          → what the token portfolio is made of, by token, group, holding, wallet, chain or custodian
//   crypto_wallet_settings      → whether a history key is set; save or clear it (admins)
//   crypto_wallet_post_preview  → what posting rows would write to the books, and what stops each transaction
//   crypto_wallet_post          → post classified rows to the books (holding transactions and their entries)
//   crypto_wallet_unpost        → take posted rows back off the books
//   crypto_token_prices         → set up token holdings' price feeds; fetch prices for a date
//   crypto_token_marks_preview  → the mark each token holding owes on a date (books nothing)
//   crypto_token_marks_book     → book the marks picked for a date
//   crypto_stage_entries        → book a date's wallet movements and token marks, staged as drafts or posted
//   crypto_cutover_preview      → what moving an entity from a lump holding to per-token holdings would write
//   crypto_cutover              → apply that cutover
//   crypto_cutover_undo         → undo an entity's cutover (admins)
//   crypto_wallet_credentials   → save or remove a Gemini account's read-only API key (admins)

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
      'the exchange\'s name as chain and an account name or number as address, and imports its history from CSV; a Gemini account ' +
      '(chain gemini, provider gemini) reads it through a read-only API key instead (crypto_wallet_credentials). The provider ' +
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
    name: 'crypto_wallet_verify',
    description:
      'Record how the fund showed it controls a wallet account: method signed_message (a message signed by the address), ' +
      'test_transaction (a small transfer from it) or custodian_statement (an exchange or custodian statement naming the fund), ' +
      'with an optional note saying where the evidence is kept. Pass method null to clear it. Anyone can watch any address, so ' +
      'an unverified wallet is an assertion, not evidence.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['wallet_id', 'method'],
      properties: {
        wallet_id: WALLET_ID,
        method: { type: ['string', 'null'], description: 'signed_message, test_transaction or custodian_statement; null clears it.' },
        note: { type: 'string' },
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
    name: 'crypto_wallet_statement',
    description:
      'One wallet\'s statement for a period, like a bank statement summary: per token, the units held at the start (opening), ' +
      'what came in and went out, the units at the end (closing), and what the chain or exchange last reported on or before the ' +
      'end, with the difference where they part. from defaults to the first of to\'s month, to to today. Spam and set-aside rows ' +
      'are left out. The movements themselves are in crypto_wallet_ledger.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['wallet_id'],
      properties: { wallet_id: WALLET_ID, from: DATE, to: DATE },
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
        value_usd: { type: ['number', 'null'], description: 'Correct the row\'s dollar value before posting (null clears it).' },
        pays_for_company_id: { type: ['string', 'null'], description: 'transfer_external out: the holding this payment bought (an investment paid in tokens).' },
        income_kind: { type: ['string', 'null'], enum: ['staking', 'airdrop', 'other', null], description: 'income: what produced it (staking by default).' },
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
    description: 'Create an asset group (name), rename or reorder one (id with name or sort_order), or remove one (id, remove: true; its tokens become ungrouped). Use the names the person gives. ' +
      'cash_equivalent: true marks a group (such as Stablecoins) whose holdings the balance sheet shows as "Cash equivalents (stablecoins)" instead of investments; they stay on the schedule of investments under the group.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string' }, name: { type: 'string' }, sort_order: { type: 'number' }, cash_equivalent: { type: 'boolean' }, remove: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_stablecoin_allocations',
    description:
      'Stablecoins an entity holds for something other than its own use: proceeds received on account of a holding and not yet ' +
      'redeployed, money set aside for a capital call, amounts owed to partners. Each has an amount at face, what it is for, the ' +
      'holding it is held for (if any) and the dates it is open. The balance sheet shows them as "Cash equivalents (stablecoins), ' +
      'allocated" and the rest as "own use". Pass as_of for only those open on a date, with their total.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { vehicle: { type: 'string', description: 'Only this entity\'s allocations.' }, as_of: DATE },
    },
  },
  {
    name: 'crypto_stablecoin_allocation_save',
    description:
      'Record stablecoins an entity holds for something other than its own use (vehicle, amount at face, purpose, allocated_on, ' +
      'and for_company_id when they are held for a holding), change one (id with the fields to change), release it (id with ' +
      'released_on: the date it stops being allocated, for example when the money is redeployed or paid out) or remove one ' +
      '(id, remove: true). Presentation only: it splits the balance sheet\'s stablecoin line into own use and allocated and posts ' +
      'nothing. The allocated line is capped at the stablecoins on the books; any excess is reported as unbacked.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'The allocation to change, release or remove.' },
        vehicle: { type: 'string', description: 'The entity whose stablecoins these are.' },
        amount: { type: 'number', description: 'US dollars at face.' },
        purpose: { type: 'string', description: 'What the stablecoins are held for, in words.' },
        for_company_id: { type: ['string', 'null'], description: 'The holding they are held for, if any.' },
        allocated_on: DATE,
        released_on: { type: ['string', 'null'], description: 'YYYY-MM-DD the allocation ends; null reopens it.' },
        notes: { type: 'string' },
        remove: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_composition',
    description:
      'What the token portfolio is made of on a date, by token, asset group (default), holding, wallet, chain or custodian (on ' +
      'chain versus each exchange): each line\'s USD value and share of the total, and by token its units and price. A token is ' +
      'valued at the ledger\'s units times its holding\'s stored daily price on the date (crypto_token_prices); with no price that ' +
      'day, at what the wallet last reported on or before it. Tokens with neither are listed under unvalued; valuedBy counts ' +
      'positions priced each way. Pass compare_to (an earlier date, such as the last period end) for each line\'s prior value and ' +
      'change; lines held then and gone now appear at zero. Chart the lines with show_chart.',
    scope: 'read',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { as_of: DATE, by: { type: 'string', enum: ['token', 'group', 'holding', 'wallet', 'chain', 'custodian'] }, compare_to: { type: 'string', description: 'YYYY-MM-DD, before as_of: show each line\'s value then and the change.' } },
    },
  },
  {
    name: 'crypto_wallet_settings',
    description:
      'Whether a wallet history key (Zerion, for EVM chains and Solana) is set, and where from (settings or the deployment\'s ' +
      'ZERION_API_KEY), whether the balance sheet shows digital assets as their own line, the token price schedule, and what each pricing day books. Pass zerion_api_key to save a key, ' +
      'or an empty string to clear it, digital_assets_line (true or false) to set the line, price_cadence / price_weekday for the price schedule, and entry_mode for what each pricing day books (admins only). Prefer the ' +
      'deployment variable or the Wallets page over pasting a key into a chat.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    runsDirectly: true,
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        zerion_api_key: { type: 'string', description: 'Omit to leave the key as it is.' },
        price_cadence: { type: 'string', enum: ['on_demand', 'daily', 'weekly', 'month_end', 'quarter_end', 'year_end'], description: 'Which days the daily tick prices tokens. On each, it also books per entry_mode.' },
        price_weekday: { type: 'number', description: 'For weekly: 0 (Sunday) to 6 (Saturday).' },
        entry_mode: { type: 'string', enum: ['draft', 'post', 'off'], description: 'What each pricing day books: the wallets\' classified movements up to that day and each token holding\'s mark at its price. draft (default): staged as draft journal entries to review and post. post: posted straight away. off: prices only.' },
        digital_assets_line: { type: 'boolean', description: 'true: the balance sheet shows digital-asset holdings (cost and unrealized) as one "Digital assets, at fair value" line instead of inside investments.' },
      },
    },
  },
  {
    name: 'crypto_wallet_post_preview',
    description:
      'What posting ledger rows would write to the books, without writing anything. Rows post one on-chain transaction at a ' +
      'time: a buy is a purchase of the token\'s holding paid in cash; a sell an exit for cash (cost basis from the fund\'s lot ' +
      'method); a swap exits what left and buys what arrived, settled in kind through 1360 (securities received); income is income ' +
      'in kind (staking, airdrop); a transfer_external out paying for a holding is an investment paid in tokens; a move between the ' +
      'entity\'s own wallets writes nothing; gas is capitalised into what the transaction acquired, otherwise written off. Each ' +
      'transaction that cannot post says why (not classified, token not mapped, no dollar value, before the cutover).',
    scope: 'write',
    ...BASE,
    runsDirectly: true,
    inputSchema: { type: 'object', additionalProperties: false, properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Ledger row ids (up to 2000). The other rows of the same on-chain transactions come with them.' },
        wallet_id: { ...WALLET_ID, description: 'Or every waiting row of one wallet (with from and to).' },
        from: DATE,
        to: DATE,
    } },
  },
  {
    name: 'crypto_wallet_post',
    description:
      'Post classified ledger rows to the books, as crypto_wallet_post_preview describes: each becomes the holding transactions ' +
      'it implies, each booking its journal entry like a hand-recorded transaction. A transaction posts whole or not at all. ' +
      'Returns how many posted and, for each that did not, why. Preview first and say what will be written.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Ledger row ids (up to 2000). The other rows of the same on-chain transactions come with them.' },
        wallet_id: { ...WALLET_ID, description: 'Or every waiting row of one wallet (with from and to).' },
        from: DATE,
        to: DATE,
    } },
  },
  {
    name: 'crypto_wallet_unpost',
    description:
      'Take posted ledger rows back off the books: deletes the holding transactions they produced (each retracting its journal ' +
      'entry; a closed period refuses) and returns the rows to unmatched so they can be corrected and posted again. The whole ' +
      'on-chain transaction comes back together.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Ledger row ids (up to 2000). The other rows of the same on-chain transactions come with them.' },
        wallet_id: { ...WALLET_ID, description: 'Or every waiting row of one wallet (with from and to).' },
        from: DATE,
        to: DATE,
    } },
  },
  {
    name: 'crypto_token_prices',
    description:
      'Daily token prices. setup_feeds: give every holding a token is mapped to a price feed (DefiLlama, with CoinGecko for what ' +
      'it cannot price), unless it already has one; dry_run shows which would be created. date: fetch and store the price for that ' +
      'date (the end of that day in UTC) for every token feed, for a period end or a cutover date. The daily worker stores ' +
      'yesterday\'s prices by itself on the days the schedule prices, and books that day\'s movements and marks as crypto_wallet_settings entry_mode says (staged as drafts by default); for any other date use crypto_stage_entries.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      setup_feeds: { type: 'boolean' },
      dry_run: { type: 'boolean', description: 'With setup_feeds: only show which feeds would be created.' },
      date: DATE,
    } },
  },
  {
    name: 'crypto_token_marks_preview',
    description:
      'The mark each token holding owes on a date, per entity past its cutover, without booking: units held, the stored price on ' +
      'or before the date, what the books carry, the value, and the unrealized gain or loss (delta) a mark would book. A stored ' +
      'price changes nothing on the books; a mark does. Lines with nothing to book say why (no price, already at value, a later ' +
      'mark). Then book the ones the person picks with crypto_token_marks_book.',
    scope: 'read',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, properties: { date: DATE } },
  },
  {
    name: 'crypto_token_marks_book',
    description:
      'Book token holdings\' marks for a date: each an unrealized gain or loss (a valuation change on the holding and its journal ' +
      'entry), as on a quoted holding\'s page. Pass picks ([{ company_id, vehicle }] from crypto_token_marks_preview) or all: true ' +
      'for every mark owed. One refused (a closed period, a later mark) does not stop the rest; skipped lists why.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['date'],
      properties: {
        date: DATE,
        picks: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['company_id', 'vehicle'], properties: { company_id: { type: 'string' }, vehicle: { type: 'string' } } } },
        all: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_stage_entries',
    description:
      'Book a date\'s wallet movements and token marks, what the schedule does on each pricing day: first every classified, ' +
      'unposted wallet row dated up to the date becomes its holding transactions, then every token holding of every entity past ' +
      'its cutover gets its mark at the stored price for the date. status draft (default) stages the journal entries for a person ' +
      'to review and post (post_drafts); post posts them. A staged mark replaces an earlier draft mark of the same month for the ' +
      'same holding and entity, so one mark per holding waits to be posted. Rows not ready (unclassified, unmapped) are counted, ' +
      'not booked. fetch_prices: store the date\'s prices first. Running a date again books only what is still owed.',
    scope: 'write',
    ...BASE,
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['date'],
      properties: {
        date: DATE,
        status: { type: 'string', enum: ['draft', 'post'] },
        fetch_prices: { type: 'boolean' },
      },
    },
  },
  {
    name: 'crypto_cutover_preview',
    description:
      'What moving an entity from one lump token holding to one holding per token on a date would write, without writing: the ' +
      'units each token holding holds on the date (from the ledger), its value (units × the stored price, the wallet\'s own ' +
      'valuation, or a value you give), the share of the lump\'s cost each takes (stablecoins and other cash-equivalent holdings at face, the rest by value), the lump\'s marks to reverse, how ' +
      'many ledger rows the opening position covers, and anything that stops it. Also returns the entity\'s existing cutover.',
    scope: 'write',
    ...BASE,
    runsDirectly: true,
    inputSchema: { type: 'object', additionalProperties: false, required: ['vehicle', 'date'], properties: {
      vehicle: { type: 'string', description: 'The entity.' },
      date: DATE,
      source_company_id: { type: 'string', description: 'The lump holding the cost comes from (omit for an entity starting fresh).' },
      values: { type: 'object', additionalProperties: { type: 'number' }, description: 'Dollar values by holding id, for holdings with no price on the date.' },
      keep_source_marks: { type: 'boolean', description: 'Leave the lump\'s marks in place.' },
    } },
  },
  {
    name: 'crypto_cutover',
    description:
      'Apply the cutover crypto_cutover_preview describes: cost transfers from the lump to each token holding (no cash, no gain), ' +
      'a mark of each to its value on the date, the lump\'s marks reversed, and the ledger rows on or before the date marked as ' +
      'covered by the opening position. Refused while the preview lists a problem. One per entity.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, required: ['vehicle', 'date'], properties: {
      vehicle: { type: 'string' },
      date: DATE,
      source_company_id: { type: 'string' },
      values: { type: 'object', additionalProperties: { type: 'number' } },
      keep_source_marks: { type: 'boolean' },
    } },
  },
  {
    name: 'crypto_cutover_undo',
    description: 'Undo an entity\'s cutover: voids its cost transfers, removes its marks and returns the covered rows to unmatched. Admins only.',
    scope: 'write',
    ...BASE,
    inputSchema: { type: 'object', additionalProperties: false, required: ['vehicle'], properties: { vehicle: { type: 'string' } } },
  },
  {
    name: 'crypto_wallet_credentials',
    description:
      'Save a Gemini exchange account\'s read-only API key and secret (an Auditor key, which cannot trade or withdraw), or remove ' +
      'them with empty strings. Admins only. Stored encrypted, apart from the wallet. Saving switches the account\'s daily sync on. ' +
      'Prefer the Wallets page over pasting a secret into a chat.',
    scope: 'write',
    domain: 'portfolio',
    accessDomain: 'admin',
    runsDirectly: true,
    inputSchema: { type: 'object', additionalProperties: false, required: ['wallet_id'], properties: {
      wallet_id: WALLET_ID, api_key: { type: 'string' }, api_secret: { type: 'string' },
    } },
  },
]
