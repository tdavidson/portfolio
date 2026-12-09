-- Metric requests (docs/spec/portfolio-monitoring.md §2).
--
-- 1. company_contacts: the people at a portfolio company, with a title and two flags. Requests go
--    to every contact who reports metrics. companies.contact_email stays the list of those
--    contacts' addresses (inbound sender matching, the Asks page and the MCP tools read it), kept in
--    step by the triggers below in both directions: saving contacts rewrites the list, and editing
--    the list (company form, import, MCP) adds or retires contacts.
-- 2. email_request_messages: the message and thread ids of each company's request email, so a
--    follow-up can be sent as a reply in the same conversation.
--
-- Both are read and written by API routes and tools holding the service role, which scope by fund
-- and entity; members get no Data API access.

create table if not exists public.company_contacts (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  name text,
  email text not null check (position('@' in email) > 1 and email = lower(email)),
  title text,
  is_primary boolean not null default false,
  reports_metrics boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists company_contacts_company_email_key
  on public.company_contacts (company_id, email);
create index if not exists company_contacts_fund_idx on public.company_contacts (fund_id);

revoke all on public.company_contacts from anon, authenticated;
grant select, insert, update, delete on public.company_contacts to service_role;
alter table public.company_contacts enable row level security;

create table if not exists public.email_request_messages (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  request_id uuid not null references public.email_requests(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  provider text not null,
  -- The provider's own id for the sent message, and (Gmail) its thread.
  provider_message_id text,
  thread_id text,
  -- The RFC 5322 Message-ID the app set on the email, for In-Reply-To and References.
  rfc_message_id text,
  subject text not null,
  created_at timestamptz not null default now()
);

create index if not exists email_request_messages_company_idx
  on public.email_request_messages (fund_id, company_id, created_at desc);

revoke all on public.email_request_messages from anon, authenticated;
grant select, insert, update, delete on public.email_request_messages to service_role;
alter table public.email_request_messages enable row level security;

-- Contacts → the company's reporting list.
create or replace function public.company_contacts_sync_list()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cid uuid := coalesce(new.company_id, old.company_id);
  list text[];
begin
  select array_agg(c.email order by c.is_primary desc, c.created_at, c.email)
    into list
    from public.company_contacts c
   where c.company_id = cid and c.reports_metrics;
  update public.companies
     set contact_email = list
   where id = cid
     and contact_email is distinct from list;
  return null;
end $$;

drop trigger if exists company_contacts_sync_list on public.company_contacts;
create trigger company_contacts_sync_list
  after insert or update or delete on public.company_contacts
  for each row execute function public.company_contacts_sync_list();

-- The company's list → contacts. Only for edits made to the list itself (depth 1), so the update
-- the trigger above makes does not echo back.
create or replace function public.companies_sync_contacts()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  wanted text[] := coalesce(array(select lower(trim(e)) from unnest(coalesce(new.contact_email, '{}')) e where position('@' in e) > 1), '{}');
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if tg_op = 'UPDATE' and new.contact_email is not distinct from old.contact_email then return null; end if;

  insert into public.company_contacts (fund_id, company_id, email, reports_metrics)
  select new.fund_id, new.id, e, true
    from (select distinct lower(trim(x)) as e from unnest(coalesce(new.contact_email, '{}')) x where position('@' in x) > 1) s
  on conflict (company_id, email) do update set reports_metrics = true, updated_at = now()
   where company_contacts.reports_metrics = false;

  update public.company_contacts
     set reports_metrics = false, updated_at = now()
   where company_id = new.id
     and reports_metrics
     and not (email = any (wanted));
  return null;
end $$;

drop trigger if exists companies_sync_contacts on public.companies;
create trigger companies_sync_contacts
  after insert or update of contact_email on public.companies
  for each row execute function public.companies_sync_contacts();

revoke execute on function public.company_contacts_sync_list() from anon, authenticated, public;
revoke execute on function public.companies_sync_contacts() from anon, authenticated, public;

-- Existing contact emails become contacts who report metrics, in the list's order. The trigger then
-- writes each list back the same, lowercased and without duplicates.
insert into public.company_contacts (fund_id, company_id, email, reports_metrics, created_at)
select distinct on (c.id, lower(trim(e))) c.fund_id, c.id, lower(trim(e)), true, now() + (o * interval '1 microsecond')
  from public.companies c
 cross join lateral unnest(c.contact_email) with ordinality as u(e, o)
 where position('@' in e) > 1
on conflict (company_id, email) do nothing;
