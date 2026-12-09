-- Mailbox reading: a member connects their own Gmail or Microsoft 365 mailbox with read access, and
-- the app picks up the mail exchanged with portfolio companies (lib/mailbox). Off by default
-- (fund_settings.mailbox_reading_enabled); each member decides for their own mailbox.
--
-- Tokens are encrypted with the fund's data key, as the sending connections are. Only headers are
-- read for mail that is not portfolio mail; nothing of it is stored. A message in two members'
-- mailboxes is taken once, by its Message-ID (mailbox_messages).

alter table public.fund_settings
  add column if not exists mailbox_reading_enabled boolean not null default false;

create table if not exists public.mailbox_connections (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('gmail', 'outlook')),
  email text not null,
  refresh_token_encrypted text not null,
  status text not null default 'active' check (status in ('active', 'error', 'disconnected')),
  last_error text,
  -- Gmail: the last historyId read. Outlook: the delta links per folder, as JSON.
  cursor jsonb,
  -- Push: Gmail watch or Graph subscription, and when it lapses.
  push_id text,
  push_client_state text,
  push_expires_at timestamptz,
  backfill_from date,
  backfill_done_at timestamptz,
  last_synced_at timestamptz,
  messages_taken integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (fund_id, user_id, provider)
);

create index if not exists mailbox_connections_active on public.mailbox_connections (fund_id) where status = 'active';

create table if not exists public.mailbox_messages (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  connection_id uuid references public.mailbox_connections(id) on delete set null,
  rfc_message_id text not null,
  provider_message_id text,
  inbound_email_id uuid references public.inbound_emails(id) on delete set null,
  taken_at timestamptz not null default now(),
  unique (fund_id, rfc_message_id)
);

create index if not exists mailbox_messages_connection on public.mailbox_messages (connection_id);

-- Read and written only by the mailbox routes, the sync worker and the mailbox tools (service role).
revoke all on public.mailbox_connections from anon, authenticated;
revoke all on public.mailbox_messages from anon, authenticated;
grant select, insert, update, delete on public.mailbox_connections to service_role;
grant select, insert, update, delete on public.mailbox_messages to service_role;
alter table public.mailbox_connections enable row level security;
alter table public.mailbox_messages enable row level security;

select public.grant_fund_settings_member_columns();
