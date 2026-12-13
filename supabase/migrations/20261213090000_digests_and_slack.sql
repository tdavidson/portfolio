-- Daily and weekly digests, each optional and chosen by each member: which events go in, and
-- whether it comes by email, by Slack or both (lib/digest). Over MCP, `digest` returns either one
-- on request. Plus the fund's Slack app, used to send members their digests as direct messages and,
-- when an admin turns it on, to approve or reject staged changes from Slack (lib/slack).
--
-- Idempotent: safe to paste again.

-- 1. Each member's digest settings, one row per member and period.
create table if not exists public.member_digests (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  period text not null check (period in ('daily', 'weekly')),
  enabled boolean not null default false,
  -- Event keys from lib/digest/events.ts; an unknown key is ignored when read.
  events text[] not null default '{}',
  -- 'email' and/or 'slack'. MCP needs no channel: `digest` answers whenever asked.
  channels text[] not null default '{email}',
  -- Weekly only: 0 = Sunday … 6 = Saturday (UTC). Daily ignores it.
  weekday smallint not null default 1 check (weekday between 0 and 6),
  last_sent_on date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint member_digests_unique unique (fund_id, user_id, period),
  constraint member_digests_channels_check check (channels <@ array['email', 'slack']::text[])
);

create index if not exists member_digests_enabled_idx on public.member_digests (fund_id) where enabled = true;

comment on table public.member_digests is
  'Per-member daily and weekly digests (lib/digest): on or off, which events, email and/or Slack, and the weekday for '
  'the weekly one. Read and written by the service role only (Settings route, MCP tools, the digests worker).';

-- Service role only: the settings route and the MCP tools act for the signed-in member, scoped in code.
revoke all on public.member_digests from anon, authenticated;
grant select, insert, update, delete on public.member_digests to service_role;
alter table public.member_digests enable row level security;

-- Members who already asked for the Monday weekly digest keep it, by email, with the same five sections.
insert into public.member_digests (fund_id, user_id, period, enabled, events, channels, weekday, last_sent_on)
select p.fund_id, p.user_id, 'weekly', true,
       array['company_updates', 'kpi_moves', 'unusual_values', 'team_notes', 'company_news'], array['email'], 1, p.last_digest_sent_on
from public.note_notification_preferences p
join public.fund_members m on m.fund_id = p.fund_id and m.user_id = p.user_id
where p.weekly_digest = true
on conflict (fund_id, user_id, period) do nothing;

-- 2. Which Slack user each member is, found by their email in the fund's Slack workspace.
create table if not exists public.member_slack_links (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  slack_team_id text not null,
  slack_user_id text not null,
  linked_at timestamptz not null default now(),
  constraint member_slack_links_member_unique unique (fund_id, user_id),
  constraint member_slack_links_slack_unique unique (fund_id, slack_team_id, slack_user_id)
);

comment on table public.member_slack_links is
  'The Slack user each member is in the fund''s Slack workspace, matched by email. Slack buttons act as this member, '
  'so only the service role reads or writes it.';

revoke all on public.member_slack_links from anon, authenticated;
grant select, insert, update, delete on public.member_slack_links to service_role;
alter table public.member_slack_links enable row level security;

-- 3. The fund's Slack app. Secrets are encrypted under the fund's data key like the other providers'
--    (the *_encrypted names keep them out of members' column grants). SLACK_BOT_TOKEN and
--    SLACK_SIGNING_SECRET in the environment fill in when Settings has none.
alter table public.fund_settings
  add column if not exists slack_bot_token_encrypted text,
  add column if not exists slack_signing_secret_encrypted text,
  add column if not exists slack_team_id text,
  add column if not exists slack_team_name text,
  -- Off by default: approving from Slack is a door an admin opens on purpose.
  add column if not exists slack_approvals_enabled boolean not null default false;

create index if not exists fund_settings_slack_team_idx on public.fund_settings (slack_team_id) where slack_team_id is not null;

select public.grant_fund_settings_member_columns();
