-- Quarterly valuations (lib/portfolio/valuations.ts).
--
-- For each holding, in each entity, at each quarter end, the fund chooses how it is carried: held
-- at the last round (the default, with no row needed), or valued with the
-- portfolio-company-valuation skill (comps, DCF and a calibration to the last round, plus a memo).
-- The choice is made quarter by quarter, so it lives on the row for that period.
--
-- A valued holding's row also keeps what stands behind the proposed mark: the memo, the workbook
-- (a company document), the proposed value and range, and the method weights. Staging the mark
-- makes a pending action that names this row; the mark itself is posted only when a person approves that
-- action (apply_valuation_mark in lib/pending-actions/registry.ts), as an ordinary mark.
--
-- Read and written only by the valuation routes and agent tools, which hold the service-role key
-- and check the portfolio domain (investments feature) themselves. So service_role alone gets
-- grants, and no authenticated policies: RLS denies by default if a grant ever creeps back.

create table public.holding_valuations (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references funds(id) on delete cascade,
  company_id uuid not null references companies(id) on delete cascade,
  vehicle_id uuid not null references fund_vehicles(id) on delete cascade,
  period_end date not null,
  method text not null default 'last_round',
  -- The proposal, once the skill has run.
  proposed_value numeric null,
  range_low numeric null,
  range_high numeric null,
  proposed_share_price numeric null,
  prior_value numeric null,
  method_weights jsonb null,
  memo text null,
  summary text null,
  workbook_document_id uuid null references company_documents(id) on delete set null,
  skill_version text null,
  prepared_by uuid null,
  prepared_at timestamptz null,
  -- Once a person approves the staged mark (a pending action naming this row), the transaction it posted.
  applied_transaction_id uuid null references investment_transactions(id) on delete set null,
  chosen_by uuid null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint holding_valuations_method_chk check (method in ('last_round', 'valued')),
  constraint holding_valuations_range_chk check (
    range_low is null or range_high is null or range_low <= range_high
  ),
  constraint holding_valuations_one_per_period unique (fund_id, company_id, vehicle_id, period_end)
);

create index holding_valuations_fund_period_idx on public.holding_valuations (fund_id, period_end);

comment on table public.holding_valuations is
  'Per holding, entity and quarter end: held at the last round or valued, and for a valued holding the memo, workbook and proposed mark that a person approves before it is posted.';

-- 1. Grants: service_role only (see the header).
revoke all on public.holding_valuations from anon, authenticated;
grant select, insert, update, delete on public.holding_valuations to service_role;

-- 2. RLS on, with no policies for anon or authenticated.
alter table public.holding_valuations enable row level security;
