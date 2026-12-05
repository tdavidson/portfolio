-- How the statements present token holdings. Two switches, both off by default, presentation only:
-- nothing is posted differently (lib/crypto-wallets/presentation.ts).
--
--   crypto_asset_groups.cash_equivalent  holdings whose tokens are all in such a group (stablecoins)
--                                         show on the balance sheet as cash equivalents
--   fund_settings.digital_assets_line     digital-asset holdings show as one balance sheet line
--
-- Paste after 20261205120000 and 20261205180000. Idempotent: safe to paste again.

alter table public.crypto_asset_groups
  add column if not exists cash_equivalent boolean not null default false;

alter table public.fund_settings
  add column if not exists digital_assets_line boolean not null default false;

-- Column grants do not follow new columns: let members read the new fund_settings column.
select public.grant_fund_settings_member_columns();
