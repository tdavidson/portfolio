-- What each token pricing day books (lib/crypto-wallets/stage.ts). On every day the price schedule
-- (token_price_cadence) prices, the daily tick also books the wallets' classified movements up to
-- that day and each token holding's mark at that day's price:
--   draft (default): staged as draft journal entries for a person to review and post
--   post:            posted straight away
--   off:             prices only, nothing booked
--
-- Paste after 20261206160000_crypto_price_cadence.sql. Idempotent: safe to paste again.

alter table public.fund_settings
  add column if not exists token_entry_mode text not null default 'draft';

alter table public.fund_settings drop constraint if exists fund_settings_token_entry_mode_check;
alter table public.fund_settings add constraint fund_settings_token_entry_mode_check
  check (token_entry_mode in ('draft', 'post', 'off'));

-- Column grants do not follow new columns: let members read the new fund_settings column.
select public.grant_fund_settings_member_columns();
