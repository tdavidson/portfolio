-- How often the daily tick stores token prices for a fund: only on demand, every day, weekly on a
-- chosen weekday (0 = Sunday), or at each month, quarter or year end. What each pricing day
-- books is token_entry_mode (20261208160000). Prices can be fetched for any date whatever the setting.
--
-- Paste after the other wallet migrations. Idempotent: safe to paste again.

alter table public.fund_settings
  add column if not exists token_price_cadence text not null default 'daily',
  add column if not exists token_price_weekday smallint not null default 5;

alter table public.fund_settings drop constraint if exists fund_settings_token_price_cadence_check;
alter table public.fund_settings add constraint fund_settings_token_price_cadence_check
  check (token_price_cadence in ('on_demand', 'daily', 'weekly', 'month_end', 'quarter_end', 'year_end'));

alter table public.fund_settings drop constraint if exists fund_settings_token_price_weekday_check;
alter table public.fund_settings add constraint fund_settings_token_price_weekday_check
  check (token_price_weekday between 0 and 6);

-- Column grants do not follow new columns: let members read the new fund_settings columns.
select public.grant_fund_settings_member_columns();
