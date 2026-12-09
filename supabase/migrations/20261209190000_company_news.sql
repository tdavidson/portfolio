-- Company news: dated items about portfolio companies found on the web (lib/companies/news.ts).
--
-- Off by default. A fund turns it on with fund_settings.company_news_enabled; only then does the
-- daily tick start the company-news worker. A company is followed when it has a website and is not
-- left out (companies.news_excluded). Each company is checked at most once a week
-- (companies.news_checked_at), and the fund's monthly token cap for the feature stops the worker.

-- 1. Companies: the website to follow, the opt-out, and when news was last looked for.
alter table public.companies
  add column if not exists website text,
  add column if not exists news_excluded boolean not null default false,
  add column if not exists news_checked_at timestamptz;

create index if not exists companies_news_due
  on public.companies (fund_id, news_checked_at nulls first)
  where website is not null and news_excluded = false;

-- 2. Fund settings: the switch and the monthly token cap (null = no cap).
alter table public.fund_settings
  add column if not exists company_news_enabled boolean not null default false,
  add column if not exists company_news_monthly_token_cap integer default 2000000;

-- 3. The items. Stored once per source address per company; nothing is stored without a source.
create table if not exists public.company_news_items (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  title text not null,
  summary text,
  url text not null check (url ~* '^https?://'),
  publisher text,
  published_on date,
  topic text not null default 'other'
    check (topic in ('funding', 'product', 'customers', 'partnership', 'leadership', 'hiring', 'recognition', 'risk', 'other')),
  importance smallint not null default 2 check (importance between 1 and 3),
  found_at timestamptz not null default now(),
  dismissed_at timestamptz,
  dismissed_by uuid references auth.users(id) on delete set null,
  unique (company_id, url)
);

create index if not exists company_news_items_fund_published
  on public.company_news_items (fund_id, published_on desc);
create index if not exists company_news_items_company
  on public.company_news_items (company_id, published_on desc);

-- Read and written only by the news routes, the worker and the company_news tool, which check the
-- company is visible to the caller: service role only, and RLS on with no member policies.
revoke all on public.company_news_items from anon, authenticated;
grant select, insert, update, delete on public.company_news_items to service_role;
alter table public.company_news_items enable row level security;

select public.grant_fund_settings_member_columns();
