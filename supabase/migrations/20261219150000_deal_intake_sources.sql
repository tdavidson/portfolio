-- Signed intake webhooks: a URL per source that another tool (a form's script, an analysis tool, a
-- CRM export) posts deals to as JSON, so they enter deal flow, the screen and the CRM write-back
-- like any emailed pitch, with no middleman service in between.
--
-- 1. deal_intake_sources: one row per webhook source. The URL's token is a bearer credential, so
--    only its SHA-256 hash is stored (shown once when made or rotated). `field_map` says which
--    payload field is the company, founder, website and so on; anything else in the payload is
--    kept with the deal as the source's report. `active` switches a source off without losing it.
-- 2. deal_intake_events: every post a source made (received, deal made, duplicate, failed), so
--    Settings shows what arrived, and a repeated post with the same external id is not a second deal.
--
-- Both are read and written only by gated routes, the public intake route and agent tools, with
-- the service-role client: service_role grants only, RLS on, no authenticated policies.

create table public.deal_intake_sources (
  id                uuid primary key default gen_random_uuid(),
  fund_id           uuid not null references public.funds(id) on delete cascade,
  name              text not null,
  token_hash        text not null unique,
  field_map         jsonb not null default '{}'::jsonb,
  -- Who owns a deal from this source when the payload names no team member (else the fund's
  -- default deal owner).
  default_owner_id  uuid references auth.users(id) on delete set null,
  active            boolean not null default true,
  last_received_at  timestamptz,
  created_by        uuid references auth.users(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create index deal_intake_sources_fund_idx on public.deal_intake_sources (fund_id);

revoke all on public.deal_intake_sources from anon, authenticated;
grant select, insert, update, delete on public.deal_intake_sources to service_role;
alter table public.deal_intake_sources enable row level security;

create table public.deal_intake_events (
  id           uuid primary key default gen_random_uuid(),
  fund_id      uuid not null references public.funds(id) on delete cascade,
  source_id    uuid not null references public.deal_intake_sources(id) on delete cascade,
  external_id  text,
  status       text not null check (status in ('received', 'created', 'duplicate', 'failed')),
  error        text,
  email_id     uuid references public.inbound_emails(id) on delete set null,
  deal_id      uuid references public.inbound_deals(id) on delete set null,
  company_name text,
  received_at  timestamptz not null default now()
);

create index deal_intake_events_source_idx on public.deal_intake_events (source_id, received_at desc);
-- One deal per external id per source: a webhook retried after a timeout is not a second deal.
create unique index deal_intake_events_external_idx
  on public.deal_intake_events (source_id, external_id) where external_id is not null and status <> 'failed';

revoke all on public.deal_intake_events from anon, authenticated;
grant select, insert, update, delete on public.deal_intake_events to service_role;
alter table public.deal_intake_events enable row level security;
