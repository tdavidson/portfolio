-- supabase/migrations/20261208140000_vehicle_mailing_address.sql
--
-- 1. An entity's mailing address, field by field, on fund_vehicles. Read and set by the Edit vehicle
--    form and the entity_profile / set_entity_profile tools (lib/vehicle-profile.ts). Writing it
--    also rewrites fund_vehicles.letterhead_address with the formatted address, so every document
--    that prints the entity's letterhead (partnership and fee invoices, notices, statements,
--    letters) prints the same one.
-- 2. On partnership_invoices: the address blocks copied when an invoice is issued (from_address,
--    to_address), so a later move doesn't rewrite a document already sent, and the dates the invoice
--    billed (billed_from, billed_through), printed as its period.
--
-- Additive, and every reader tolerates its absence. No new table, so no grants: both tables keep
-- the ones they already have. Safe to paste twice.

alter table public.fund_vehicles add column if not exists address_line1 text;
alter table public.fund_vehicles add column if not exists address_line2 text;
alter table public.fund_vehicles add column if not exists address_city text;
alter table public.fund_vehicles add column if not exists address_region text;
alter table public.fund_vehicles add column if not exists address_postal_code text;
alter table public.fund_vehicles add column if not exists address_country text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'fund_vehicles_mailing_address_check') then
    alter table public.fund_vehicles add constraint fund_vehicles_mailing_address_check check (
      (address_line1 is null or char_length(address_line1) <= 200)
      and (address_line2 is null or char_length(address_line2) <= 200)
      and (address_city is null or char_length(address_city) <= 100)
      and (address_region is null or char_length(address_region) <= 100)
      and (address_postal_code is null or char_length(address_postal_code) <= 20)
      and (address_country is null or address_country ~ '^[A-Z]{2}$')
      -- The street line is required once any other part is set.
      and (address_line1 is not null or (address_line2 is null and address_city is null and address_region is null and address_postal_code is null))
    );
  end if;
end $$;

alter table public.partnership_invoices add column if not exists from_address text;
alter table public.partnership_invoices add column if not exists to_address text;
alter table public.partnership_invoices add column if not exists billed_from date;
alter table public.partnership_invoices add column if not exists billed_through date;
