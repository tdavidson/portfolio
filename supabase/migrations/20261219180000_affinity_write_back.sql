-- Affinity write-back: after a deal is screened, the app proposes what to record in the fund's
-- Affinity (a screening note, mapped field values, and optionally a new list entry for a new deal),
-- and posts it once a team member approves, or at once when the fund turns on auto-post.
-- Both tables are read and written only by the server (service role): what reaches Affinity is
-- decided in application code, never from the browser.

create table public.affinity_write_settings (
  fund_id          uuid primary key references public.funds(id) on delete cascade,
  -- Off until an admin turns it on.
  enabled          boolean not null default false,
  -- Post without approval. Off at launch.
  auto_post        boolean not null default false,
  -- Create the company and its list entry when a new deal is not in Affinity yet. Off by default:
  -- otherwise only companies already on the list are written to.
  create_entries   boolean not null default false,
  -- The Affinity list deals live on.
  list_id          bigint,
  write_note       boolean not null default true,
  -- Screen output key → Affinity field id, e.g. {"pass_reason": 123}. Never the status or owner field.
  field_map        jsonb not null default '{}'::jsonb,
  -- Set only on entries the app creates.
  status_field_id  bigint,
  -- Where the deal came from → the status option to give a new entry: "email", "app", "mcp",
  -- "intake:<source id>", or "default".
  status_by_source jsonb not null default '{}'::jsonb,
  owner_field_id   bigint,
  -- Whose Affinity key posts when the deal's owner has none connected.
  writer_user_id   uuid references auth.users(id) on delete set null,
  updated_by       uuid references auth.users(id) on delete set null,
  updated_at       timestamptz not null default now()
);

revoke all on public.affinity_write_settings from anon, authenticated;
grant select, insert, update, delete on public.affinity_write_settings to service_role;
alter table public.affinity_write_settings enable row level security;

create table public.affinity_writes (
  id           uuid primary key default gen_random_uuid(),
  fund_id      uuid not null references public.funds(id) on delete cascade,
  deal_id      uuid not null references public.inbound_deals(id) on delete cascade,
  screen_id    uuid references public.deal_screens(id) on delete cascade,
  -- proposed → posted / failed / skipped (not in Affinity and creating is off) / rejected.
  status       text not null default 'proposed'
    check (status in ('proposed', 'posting', 'posted', 'failed', 'skipped', 'rejected')),
  -- What will be written: company, note, field values, whether to create the entry, owner.
  plan         jsonb not null,
  -- The member whose key posted it.
  as_user_id   uuid references auth.users(id) on delete set null,
  -- Affinity ids written (organization, list entry, note, field values).
  result       jsonb,
  error        text,
  decided_by   uuid references auth.users(id) on delete set null,
  decided_at   timestamptz,
  posted_at    timestamptz,
  created_at   timestamptz not null default now()
);

create unique index affinity_writes_screen_idx on public.affinity_writes (screen_id) where screen_id is not null;
create index affinity_writes_fund_status_idx on public.affinity_writes (fund_id, status, created_at desc);
create index affinity_writes_deal_idx on public.affinity_writes (deal_id, created_at desc);

revoke all on public.affinity_writes from anon, authenticated;
grant select, insert, update, delete on public.affinity_writes to service_role;
alter table public.affinity_writes enable row level security;
