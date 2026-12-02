-- Sending through Outlook (Microsoft 365), and optional follow-up emails to portfolio companies that
-- have not answered the quarterly data request.
--
-- Outlook works like Gmail: one admin connects a mailbox per fund and the app keeps an encrypted
-- refresh token, so email goes out from that mailbox through Microsoft Graph. The app registration
-- (client id, secret, tenant) can be saved here per fund or set once in the deployment's environment
-- (MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET, MICROSOFT_TENANT_ID).
--
-- Follow-ups are off until a fund turns them on. The fund sets the subject, the text and the
-- schedule; company_followup_sends records each one sent, so a daily run never sends a step twice.
-- Idempotent: safe to paste again.

alter table public.fund_settings
  add column if not exists microsoft_client_id text,
  add column if not exists microsoft_client_secret_encrypted text,
  add column if not exists microsoft_tenant_id text,
  add column if not exists microsoft_refresh_token_encrypted text,
  add column if not exists microsoft_account_email text,
  add column if not exists outlook_send_as text,
  add column if not exists company_followup_enabled boolean not null default false,
  add column if not exists company_followup_settings jsonb;

-- 'outlook' joins the outbound providers. 'mailgun' stays allowed until
-- supabase/pending-deploy/drop_mailgun.sql narrows the check.
alter table public.fund_settings drop constraint if exists fund_settings_outbound_email_provider_check;
alter table public.fund_settings
  add constraint fund_settings_outbound_email_provider_check
  check (outbound_email_provider in ('resend', 'postmark', 'gmail', 'outlook', 'mailgun'));

-- asks_email_provider never had a check. NOT VALID so an old odd value can't fail the paste; new
-- writes are checked.
alter table public.fund_settings drop constraint if exists fund_settings_asks_email_provider_check;
alter table public.fund_settings
  add constraint fund_settings_asks_email_provider_check
  check (asks_email_provider in ('resend', 'postmark', 'gmail', 'outlook', 'mailgun')) not valid;

create table if not exists public.company_followup_sends (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  year integer not null,
  quarter integer not null check (quarter between 1 and 4),
  -- Which step of the schedule this was: b<N> (N days before due), d0 (the due date), o<N> (the Nth
  -- overdue follow-up), or manual:<timestamp> for one an admin sent by hand.
  step_key text not null,
  recipients text,
  error text,
  sent_by uuid references auth.users(id) on delete set null,
  sent_at timestamptz not null default now(),
  unique (fund_id, company_id, year, quarter, step_key)
);

create index if not exists company_followup_sends_fund_period
  on public.company_followup_sends (fund_id, year, quarter);

-- Service role only: the Asks routes, the MCP tools and the cron read and write it with the
-- service-role key behind the asks feature gate. Revoke first, since older projects still
-- auto-grant new public tables to anon/authenticated.
revoke all on public.company_followup_sends from anon, authenticated;
grant select, insert, update, delete on public.company_followup_sends to service_role;

-- RLS on with no policies: if a grant ever creeps back, every row is still denied.
alter table public.company_followup_sends enable row level security;

select public.grant_fund_settings_member_columns();
