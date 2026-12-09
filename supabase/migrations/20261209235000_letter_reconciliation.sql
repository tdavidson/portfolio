-- Reconciliation and figure sets behind quarterly LP letters (lib/letter-reconciliation).
--
-- Before a letter is drafted, its vehicle's figures are reconciled as of the quarter end: books to
-- the outside general ledger, the portfolio to the books, marks to the documents behind them, cash
-- events three ways, tokens to prices, the roll-forward from the last final letter, and the
-- administrator. Each run is kept (letter_reconciliations). A break a person explains is kept apart
-- (letter_reconciliation_explanations) so it carries to later runs while its difference is unchanged.
-- A passing run freezes the figures a letter may use (letter_figure_sets); each draft points to one.
--
-- Whether the checks block marking a letter final is a per-vehicle choice (letter_check_settings):
-- advisory unless the vehicle opts in to 'required'.
--
-- Mark provenance: a manager NAV statement, a capital notice and a manual mark can name the document
-- behind them. A mark without one is shown as "mark only" wherever it appears.
--
-- Every reader is a gated route or agent tool holding the service-role key, so the new tables are
-- granted to service_role alone, reads included, with RLS on and no authenticated policies.
-- Additive and idempotent: safe to run twice.

-- 1. Reconciliation runs.
create table if not exists public.letter_reconciliations (
  id            uuid primary key default gen_random_uuid(),
  fund_id       uuid not null references funds(id) on delete cascade,
  vehicle_id    uuid not null references fund_vehicles(id) on delete cascade,
  quarter_end   date not null,
  status        text not null check (status in ('passed', 'open')),
  checks        jsonb not null default '[]'::jsonb,
  holdings      jsonb not null default '[]'::jsonb,
  summary       jsonb not null default '{}'::jsonb,
  -- What the caller supplied (outside GL source, trial balance and journal counts, administrator
  -- figures and where they were read), never the rows themselves beyond what the checks cite.
  inputs        jsonb not null default '{}'::jsonb,
  -- The newest change to the vehicle's figures dated on or before the quarter end, when the run read
  -- them. A later change makes the run out of date.
  watermark     timestamptz,
  run_by        uuid,
  run_at        timestamptz not null default now()
);
create index if not exists letter_reconciliations_vehicle_quarter
  on public.letter_reconciliations (fund_id, vehicle_id, quarter_end, run_at desc);

-- 2. Explained breaks, by check key, carried to later runs while the difference is the same.
create table if not exists public.letter_reconciliation_explanations (
  id            uuid primary key default gen_random_uuid(),
  fund_id       uuid not null references funds(id) on delete cascade,
  vehicle_id    uuid not null references fund_vehicles(id) on delete cascade,
  quarter_end   date not null,
  check_key     text not null,
  difference    numeric,
  note          text not null check (length(trim(note)) > 0),
  explained_by  uuid,
  explained_at  timestamptz not null default now()
);
create unique index if not exists letter_reconciliation_explanations_key
  on public.letter_reconciliation_explanations (fund_id, vehicle_id, quarter_end, check_key);

-- 3. Frozen figure sets.
create table if not exists public.letter_figure_sets (
  id                 uuid primary key default gen_random_uuid(),
  fund_id            uuid not null references funds(id) on delete cascade,
  vehicle_id         uuid not null references fund_vehicles(id) on delete cascade,
  quarter_end        date not null,
  reconciliation_id  uuid references public.letter_reconciliations(id) on delete set null,
  figures            jsonb not null,
  content_hash       text not null,
  watermark          timestamptz,
  frozen_by          uuid,
  frozen_at          timestamptz not null default now()
);
create index if not exists letter_figure_sets_vehicle_quarter
  on public.letter_figure_sets (fund_id, vehicle_id, quarter_end, frozen_at desc);

-- 4. Per-vehicle setting: advisory (default) or required.
create table if not exists public.letter_check_settings (
  id          uuid primary key default gen_random_uuid(),
  fund_id     uuid not null references funds(id) on delete cascade,
  vehicle_id  uuid not null references fund_vehicles(id) on delete cascade,
  mode        text not null default 'advisory' check (mode in ('advisory', 'required')),
  tolerance   numeric not null default 1 check (tolerance >= 0),
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);
create unique index if not exists letter_check_settings_vehicle
  on public.letter_check_settings (fund_id, vehicle_id);

-- 5. A letter draft points to the figure set it was written from.
alter table public.lp_letters
  add column if not exists figure_set_id uuid references public.letter_figure_sets(id) on delete set null;

-- 6. Mark provenance: the document behind a NAV statement, a capital notice or a manual mark.
--    fund_nav_statements.document_id already exists (no foreign key); new columns reference the
--    holding's documents and are cleared if the document is deleted.
alter table public.fund_capital_events
  add column if not exists document_id uuid references public.company_documents(id) on delete set null;
alter table public.investment_transactions
  add column if not exists document_id uuid references public.company_documents(id) on delete set null;

-- Grants: service role only (see the header).
revoke all on public.letter_reconciliations from anon, authenticated;
revoke all on public.letter_reconciliation_explanations from anon, authenticated;
revoke all on public.letter_figure_sets from anon, authenticated;
revoke all on public.letter_check_settings from anon, authenticated;
grant select, insert, update, delete on public.letter_reconciliations to service_role;
grant select, insert, update, delete on public.letter_reconciliation_explanations to service_role;
grant select, insert, update, delete on public.letter_figure_sets to service_role;
grant select, insert, update, delete on public.letter_check_settings to service_role;

alter table public.letter_reconciliations enable row level security;
alter table public.letter_reconciliation_explanations enable row level security;
alter table public.letter_figure_sets enable row level security;
alter table public.letter_check_settings enable row level security;
