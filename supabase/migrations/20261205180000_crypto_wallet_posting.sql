-- Posting the wallet ledger to the books, the cutover from a lump holding, and exchange API access.
--
-- 20261205120000 recorded and classified wallet movements without touching the books. Posting turns
-- a classified movement into the holding transactions it implies (a purchase, an exit, income in
-- kind, a swap settled in kind through 1360), each of which books its own journal entry the way a
-- hand-recorded transaction does. A row keeps the ids of the transactions it produced so it can be
-- unposted exactly.
--
-- THE CUTOVER. A fund that carried its tokens as one lump holding moves to per-token holdings on a
-- date: the lump's cost is transferred to each token's holding (cost transfers, no gain), each token
-- is marked to its price on that date, and the ledger rows on or before the date are covered by that
-- opening position (status 'opening') rather than posted one by one.
--
-- Every new table is service role only, like the ledger itself. Idempotent: safe to paste again.

-- ---------------------------------------------------------------------------
-- 1. Posting links on the ledger.
-- ---------------------------------------------------------------------------
alter table public.crypto_wallet_transactions
  add column if not exists posted_txn_ids uuid[] not null default '{}',
  add column if not exists posted_at timestamptz,
  add column if not exists posted_by uuid references auth.users(id) on delete set null,
  -- transfer_external out: the holding this payment bought (an investment paid in tokens).
  add column if not exists pays_for_company_id uuid references public.companies(id) on delete set null,
  -- income: what produced it, which decides the income line.
  add column if not exists income_kind text;

alter table public.crypto_wallet_transactions drop constraint if exists crypto_wallet_transactions_status_check;
alter table public.crypto_wallet_transactions add constraint crypto_wallet_transactions_status_check
  check (status in ('unmatched', 'posted', 'ignored', 'opening'));
alter table public.crypto_wallet_transactions drop constraint if exists crypto_wallet_transactions_income_kind_check;
alter table public.crypto_wallet_transactions add constraint crypto_wallet_transactions_income_kind_check
  check (income_kind is null or income_kind in ('staking', 'airdrop', 'other'));

comment on column public.crypto_wallet_transactions.posted_txn_ids is
  'The investment_transactions this movement produced when posted. Unposting deletes exactly these.';

-- ---------------------------------------------------------------------------
-- 2. Cutovers: one per entity.
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_cutovers (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  portfolio_group text not null,
  cutover_date date not null,
  -- The lump holding the cost came from (null when there was none: a fund starting fresh).
  source_company_id uuid references public.companies(id) on delete set null,
  cost_moved numeric not null default 0,
  -- What was written, so the cutover can be described and undone.
  entry_ids uuid[] not null default '{}',
  txn_ids uuid[] not null default '{}',
  lines jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (fund_id, portfolio_group)
);

-- ---------------------------------------------------------------------------
-- 3. Exchange API credentials, apart from crypto_wallets (which members can read).
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_wallet_credentials (
  wallet_id uuid primary key references public.crypto_wallets(id) on delete cascade,
  fund_id uuid not null references public.funds(id) on delete cascade,
  api_key_encrypted text not null,
  api_secret_encrypted text not null,
  updated_at timestamptz not null default now()
);

alter table public.crypto_wallets drop constraint if exists crypto_wallets_provider_check;
alter table public.crypto_wallets add constraint crypto_wallets_provider_check
  check (provider in ('manual', 'zerion', 'bitcoin', 'csv', 'gemini'));

alter table public.crypto_wallet_transactions drop constraint if exists crypto_wallet_transactions_source_check;
alter table public.crypto_wallet_transactions add constraint crypto_wallet_transactions_source_check
  check (source in ('zerion', 'bitcoin', 'csv', 'manual', 'gemini'));

-- ---------------------------------------------------------------------------
-- 4. Grants and RLS: service role only.
-- ---------------------------------------------------------------------------
revoke all on public.crypto_cutovers from anon, authenticated;
revoke all on public.crypto_wallet_credentials from anon, authenticated;
grant select, insert, update, delete on public.crypto_cutovers to service_role;
grant select, insert, update, delete on public.crypto_wallet_credentials to service_role;
alter table public.crypto_cutovers enable row level security;
alter table public.crypto_wallet_credentials enable row level security;

comment on table public.crypto_cutovers is 'The date an entity moved from a lump token holding to per-token holdings, and what that wrote.';
comment on table public.crypto_wallet_credentials is 'Read-only exchange API keys for a wallet account, encrypted under the fund key. Service role only.';
