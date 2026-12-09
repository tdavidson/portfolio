-- Stablecoin allocations: the part of an entity's stablecoins that is held for something other than
-- the entity's own use (proceeds received on account of a holding and not yet redeployed, money
-- set aside for a capital call or owed to partners). The balance sheet splits "Cash equivalents
-- (stablecoins)" into own use and allocated as of its date; nothing is posted differently.
--
-- An allocation is a dollar amount at face for one entity, from allocated_on until released_on
-- (open while null), with what it is for in words and, where there is one, the holding it is held
-- for. It is not tied to a token or a wallet: stablecoins are fungible, and a wallet can hold both
-- kinds at once.
--
-- Read and written only by the service role (the MCP tools and the statements), which scope each
-- row to the caller's entities; no browser path reads it. Idempotent: safe to paste again.

create table if not exists public.crypto_stablecoin_allocations (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  -- The entity whose books the allocation is in (fund_vehicles.name, as crypto_wallets.portfolio_group).
  portfolio_group text not null,
  amount numeric(20, 2) not null check (amount > 0),
  purpose text not null check (length(purpose) between 1 and 200),
  -- The holding the stablecoins are held for, when there is one.
  for_company_id uuid references public.companies(id) on delete set null,
  allocated_on date not null,
  released_on date,
  notes text check (notes is null or length(notes) <= 2000),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint crypto_stablecoin_allocations_dates_check check (released_on is null or released_on >= allocated_on)
);

create index if not exists crypto_stablecoin_allocations_fund_idx
  on public.crypto_stablecoin_allocations (fund_id, portfolio_group, allocated_on);

comment on table public.crypto_stablecoin_allocations is
  'Stablecoins an entity holds for something other than its own use, at face. The balance sheet shows them '
  'as "Cash equivalents (stablecoins), allocated" between allocated_on and released_on. Presentation only.';

-- Service role only, like the other wallet tables: the gated tools are the only readers.
revoke all on public.crypto_stablecoin_allocations from anon, authenticated;
grant select, insert, update, delete on public.crypto_stablecoin_allocations to service_role;
alter table public.crypto_stablecoin_allocations enable row level security;
