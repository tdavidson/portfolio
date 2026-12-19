-- Deal screening with the fund's own screening skill, run on every inbound deal, plus the deal owner.
--
-- 1. deal_screening_skills: the fund's screening skill (SKILL.md and any reference files), one row
--    per saved version, the newest active one used. A fund's skill is its own content, kept only in
--    its database, never in the repository. Read and written only through gated routes and agent
--    tools with the service-role client, so the Data API grant is service_role alone and there are
--    no authenticated policies (RLS denies by default), as for diligence_memo_voice.
-- 2. deal_screens: every screen run on an inbound deal (automatic, from the app, over MCP, or by an
--    assistant that ran the skill itself). Same posture: service_role only.
-- 3. inbound_deals: the screen queue (screen_status ...), the latest screen, and the deal owner:
--    the team member the deal came to (the forwarder of an email, the person who added it, or the
--    fund's default owner).
-- 4. fund_settings.deal_default_owner_id: who owns a pitch that reached the fund with no member
--    behind it (a founder writing straight to the inbound address, the public submission form).

create table public.deal_screening_skills (
  id            uuid primary key default gen_random_uuid(),
  fund_id       uuid not null references public.funds(id) on delete cascade,
  version       integer not null,
  name          text not null,
  description   text,
  skill_md      text not null,
  -- Other files of the skill, as [{ path, content }] (text files only), e.g. references/rubric.md.
  files         jsonb not null default '[]'::jsonb,
  active        boolean not null default true,
  -- The copy of this version uploaded to the fund's Anthropic account to run with code execution
  -- (only for skills with scripts), and a hash of the key it was uploaded with.
  anthropic_skill_id text,
  anthropic_key_hash text,
  created_by    uuid references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  unique (fund_id, version)
);

create index deal_screening_skills_fund_active_idx
  on public.deal_screening_skills (fund_id, version desc) where active;

revoke all on public.deal_screening_skills from anon, authenticated;
grant select, insert, update, delete on public.deal_screening_skills to service_role;
alter table public.deal_screening_skills enable row level security;

create table public.deal_screens (
  id            uuid primary key default gen_random_uuid(),
  fund_id       uuid not null references public.funds(id) on delete cascade,
  deal_id       uuid not null references public.inbound_deals(id) on delete cascade,
  skill_id      uuid references public.deal_screening_skills(id) on delete set null,
  skill_version integer,
  -- How the screen was started: automatic (on arrival or the daily sweep), app (Run screen),
  -- mcp (deals_screen), assistant (an assistant ran the skill itself and saved it).
  door          text not null check (door in ('automatic', 'app', 'mcp', 'assistant')),
  run_by        uuid references auth.users(id) on delete set null,
  runner        text check (runner in ('text', 'skills_api', 'assistant')),
  verdict       text not null check (verdict in ('advance', 'maybe', 'pass')),
  fit_score     text check (fit_score in ('strong', 'moderate', 'weak', 'out_of_thesis', 'spam')),
  summary       text,
  report_md     text,
  fields        jsonb not null default '{}'::jsonb,
  -- Values the skill wants written to the CRM; used by the Affinity write-back.
  affinity      jsonb,
  model         text,
  created_at    timestamptz not null default now()
);

create index deal_screens_deal_idx on public.deal_screens (deal_id, created_at desc);

revoke all on public.deal_screens from anon, authenticated;
grant select, insert, update, delete on public.deal_screens to service_role;
alter table public.deal_screens enable row level security;

alter table public.inbound_deals
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null,
  add column if not exists screen_status text
    check (screen_status in ('pending', 'running', 'done', 'failed', 'skipped')),
  add column if not exists screen_error text,
  add column if not exists screen_attempts integer not null default 0,
  add column if not exists screen_door text,
  add column if not exists screen_requested_by uuid references auth.users(id) on delete set null,
  -- When the worker claimed it, so a screen stranded by a killed run is retried.
  add column if not exists screen_started_at timestamptz,
  add column if not exists screened_at timestamptz,
  add column if not exists latest_screen_id uuid references public.deal_screens(id) on delete set null;

-- The queue the deal-screen worker and the daily tick read.
create index if not exists inbound_deals_screen_queue_idx
  on public.inbound_deals (screen_status, created_at) where screen_status in ('pending', 'running');

alter table public.fund_settings
  add column if not exists deal_default_owner_id uuid references auth.users(id) on delete set null;

select public.grant_fund_settings_member_columns();
