-- Deal intake mailbox: an admin connects one mailbox for the fund, such as deals@ on the fund's own
-- domain, and the app reads every message that arrives in it, the way mail sent to the inbound
-- address is read (lib/mailbox, purpose 'intake'). A member's own mailbox (purpose 'member') keeps
-- reading only portfolio mail.
--
-- mailbox_address: for Microsoft 365, the shared mailbox read with the signed-in admin's access
-- (Mail.Read.Shared). Empty means the signed-in mailbox itself.

alter table public.mailbox_connections
  add column if not exists purpose text not null default 'member',
  add column if not exists mailbox_address text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mailbox_connections_purpose_check') then
    alter table public.mailbox_connections
      add constraint mailbox_connections_purpose_check check (purpose in ('member', 'intake'));
  end if;
end $$;

-- A member may connect their own mailbox and also the fund's intake mailbox with the same provider.
alter table public.mailbox_connections drop constraint if exists mailbox_connections_fund_id_user_id_provider_key;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mailbox_connections_fund_user_provider_purpose_key') then
    alter table public.mailbox_connections
      add constraint mailbox_connections_fund_user_provider_purpose_key unique (fund_id, user_id, provider, purpose);
  end if;
end $$;

-- One intake mailbox per fund.
create unique index if not exists mailbox_connections_one_intake
  on public.mailbox_connections (fund_id) where purpose = 'intake';
