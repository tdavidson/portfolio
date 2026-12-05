-- Wallet accounts and their ledger: any number of on-chain addresses or exchange accounts per
-- entity, each with its full history of token movements, like a bank account and its statement.
--
-- WHY THE WALLET STOPS BELONGING TO ONE HOLDING. 20260822000000 attached each watched address to
-- one digital-asset holding. A real wallet holds many tokens, so a fund with eight tokens in one
-- address had to pick one of them. Now a wallet (company_id null) is an ACCOUNT: its ledger rows
-- name the token, and each token maps to the holding it is reported under. Wallets already attached
-- to a holding keep working exactly as before (company_id set).
--
-- Phase 1 records and classifies; nothing here writes the books. Posting comes later and will set
-- crypto_wallet_transactions.status = 'posted' and journal_entry_id.
--
-- Every new table is read and written only by the service role (the wallet routes, the MCP tools
-- and the sync worker), which scope each row to the caller's entities; no browser path reads them.
-- Idempotent: safe to paste again.

-- ---------------------------------------------------------------------------
-- 1. Wallets become accounts.
-- ---------------------------------------------------------------------------
alter table public.crypto_wallets alter column company_id drop not null;

alter table public.crypto_wallets
  add column if not exists kind text not null default 'onchain',
  add column if not exists provider text not null default 'manual',
  add column if not exists sync_enabled boolean not null default false,
  add column if not exists last_synced_at timestamptz,
  -- Where the next sync starts: the newest movement already read, and a provider page link while a
  -- long history is still being read in pieces.
  add column if not exists sync_state jsonb,
  add column if not exists last_sync_error text,
  -- The earliest date to read history from (null = all of it).
  add column if not exists history_from date;

alter table public.crypto_wallets drop constraint if exists crypto_wallets_kind_check;
alter table public.crypto_wallets add constraint crypto_wallets_kind_check check (kind in ('onchain', 'exchange'));
alter table public.crypto_wallets drop constraint if exists crypto_wallets_provider_check;
alter table public.crypto_wallets add constraint crypto_wallets_provider_check check (provider in ('manual', 'zerion', 'bitcoin', 'csv'));

comment on column public.crypto_wallets.company_id is
  'The digital-asset holding this address was attached to (the older, single-asset model). Null for a '
  'wallet account, whose ledger rows name each token.';

-- ---------------------------------------------------------------------------
-- 2. Asset groups: the fund's own buckets for tokens (Majors, DeFi, Stablecoins, ...).
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_asset_groups (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists crypto_asset_groups_name_idx on public.crypto_asset_groups (fund_id, lower(name));

-- ---------------------------------------------------------------------------
-- 3. Tokens: one asset on one chain (or at one exchange), mapped to its holding and group.
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_tokens (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  -- '<chain>:<contract>' or '<chain>:native'; '<exchange>:<SYMBOL>' at an exchange.
  token_key text not null,
  chain text not null,
  contract_address text,
  symbol text not null,
  name text,
  decimals int,
  provider_id text,
  verified boolean,
  -- The holding this token is reported under. Several tokens can map to one holding (the same coin
  -- on two chains, or a token that belongs to a portfolio company's holding).
  company_id uuid references public.companies(id) on delete set null,
  group_id uuid references public.crypto_asset_groups(id) on delete set null,
  -- units: units × price. value_only: no clean per-token number (a locked or vote-escrowed position,
  -- an LP share), carried at its total value.
  valuation text not null default 'units' check (valuation in ('units', 'value_only')),
  status text not null default 'active' check (status in ('active', 'ignored', 'spam')),
  notes text check (notes is null or length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (fund_id, token_key)
);
create index if not exists crypto_tokens_company_idx on public.crypto_tokens (fund_id, company_id);

-- ---------------------------------------------------------------------------
-- 4. The wallet ledger: one row per token movement in or out.
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  wallet_id uuid not null references public.crypto_wallets(id) on delete cascade,
  -- Stable per movement (transaction hash, direction, token, amount), so a re-sync adds nothing twice
  -- and never overwrites a person's classification.
  dedup_key text not null,
  tx_hash text,
  block_height bigint,
  txn_at timestamptz not null,
  txn_date date not null,
  chain text not null,
  token_id uuid references public.crypto_tokens(id) on delete set null,
  direction text not null check (direction in ('in', 'out')),
  -- numeric with no scale: an 18-decimal quantity is ordinary and must not be rounded.
  units numeric not null check (units >= 0),
  value_usd numeric,
  price_usd numeric,
  is_fee boolean not null default false,
  counterparty text,
  operation text,
  classification text not null default 'unclassified' check (classification in (
    'unclassified', 'buy', 'sell', 'swap', 'transfer_internal', 'transfer_external', 'income', 'fee', 'spam', 'other')),
  status text not null default 'unmatched' check (status in ('unmatched', 'posted', 'ignored')),
  flag_reason text check (flag_reason is null or flag_reason in ('provider_trash', 'address_poisoning', 'dust_unknown_sender', 'zero_value')),
  note text check (note is null or length(note) <= 2000),
  journal_entry_id uuid references public.journal_entries(id) on delete set null,
  source text not null default 'zerion' check (source in ('zerion', 'bitcoin', 'csv', 'manual')),
  raw jsonb,
  classified_by uuid references auth.users(id) on delete set null,
  classified_at timestamptz,
  imported_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (wallet_id, dedup_key)
);
create index if not exists crypto_wallet_transactions_wallet_idx on public.crypto_wallet_transactions (wallet_id, txn_at desc);
create index if not exists crypto_wallet_transactions_token_idx on public.crypto_wallet_transactions (fund_id, token_id);
create index if not exists crypto_wallet_transactions_status_idx on public.crypto_wallet_transactions (fund_id, status, classification);

-- ---------------------------------------------------------------------------
-- 5. Observed positions: what the chain (or the exchange) says a wallet holds on a date, per token.
-- ---------------------------------------------------------------------------
-- The chain's answer, kept beside the ledger's own sum so any gap shows. A staked or deposited
-- position is its own row (position_key), since the same token can sit in the wallet and in a vault.
create table if not exists public.crypto_wallet_positions (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  wallet_id uuid not null references public.crypto_wallets(id) on delete cascade,
  token_id uuid not null references public.crypto_tokens(id) on delete cascade,
  as_of_date date not null,
  position_key text not null default 'wallet',
  position_type text not null default 'wallet',
  protocol text,
  units numeric not null check (units >= 0),
  value_usd numeric,
  price_usd numeric,
  block_height bigint,
  source text not null default 'zerion',
  created_at timestamptz not null default now(),
  unique (wallet_id, token_id, as_of_date, position_key)
);
create index if not exists crypto_wallet_positions_wallet_idx on public.crypto_wallet_positions (wallet_id, as_of_date desc);

-- ---------------------------------------------------------------------------
-- 6. The history provider's key, per fund (or ZERION_API_KEY on the deployment).
-- ---------------------------------------------------------------------------
alter table public.fund_settings add column if not exists zerion_api_key_encrypted text;

-- ---------------------------------------------------------------------------
-- 7. Grants and RLS: service role only.
-- ---------------------------------------------------------------------------
revoke all on public.crypto_asset_groups from anon, authenticated;
revoke all on public.crypto_tokens from anon, authenticated;
revoke all on public.crypto_wallet_transactions from anon, authenticated;
revoke all on public.crypto_wallet_positions from anon, authenticated;
grant select, insert, update, delete on public.crypto_asset_groups to service_role;
grant select, insert, update, delete on public.crypto_tokens to service_role;
grant select, insert, update, delete on public.crypto_wallet_transactions to service_role;
grant select, insert, update, delete on public.crypto_wallet_positions to service_role;
alter table public.crypto_asset_groups enable row level security;
alter table public.crypto_tokens enable row level security;
alter table public.crypto_wallet_transactions enable row level security;
alter table public.crypto_wallet_positions enable row level security;

comment on table public.crypto_asset_groups is 'A fund''s groups for tokens (Majors, DeFi, Stablecoins), used for subtotals and composition reports.';
comment on table public.crypto_tokens is 'One token on one chain or at one exchange, mapped to the holding it is reported under and to an asset group.';
comment on table public.crypto_wallet_transactions is 'The wallet ledger: one row per token movement in or out of a wallet account, with its classification.';
comment on table public.crypto_wallet_positions is 'What the chain or exchange reported a wallet holding on a date, per token and position.';

-- Members read fund_settings column by column; a new column needs the grants re-issued.
select public.grant_fund_settings_member_columns();
