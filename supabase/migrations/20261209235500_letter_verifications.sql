-- Verification log for quarterly LP letters (lib/letter-verification).
--
-- Each run checks a letter's text (as saved, or an edited document's text) against the frozen figure
-- set it was written from: every number matched, every table's totals added up, the figures re-read
-- live, and the narrative checks (names, valuation disclosure, claims and market figures). The run is
-- kept with the hash of the text it checked, so marking final can tell whether the saved letter is
-- the one that passed. In a vehicle that requires the letter checks, marking final needs a passing
-- run on the current text.
--
-- Read and written only by the letter routes and agent tools holding the service-role key, so the
-- table is granted to service_role alone, with RLS on and no authenticated policies.
-- Additive and idempotent: safe to run twice.

create table if not exists public.letter_verifications (
  id             uuid primary key default gen_random_uuid(),
  fund_id        uuid not null references funds(id) on delete cascade,
  letter_id      uuid not null references public.lp_letters(id) on delete cascade,
  figure_set_id  uuid references public.letter_figure_sets(id) on delete set null,
  -- sha256 of the letter body checked (internal notes left out).
  text_hash      text not null,
  source         text not null check (source in ('saved', 'document')),
  status         text not null check (status in ('passed', 'failed')),
  summary        jsonb not null default '{}'::jsonb,
  findings       jsonb not null default '[]'::jsonb,
  -- How the narrative was read: by the fund's model, by the assistant (its findings recorded), or
  -- left to a reader (the sentences to judge are returned, nothing recorded).
  narrative      jsonb not null default '{}'::jsonb,
  run_by         uuid,
  run_at         timestamptz not null default now()
);
create index if not exists letter_verifications_letter
  on public.letter_verifications (fund_id, letter_id, run_at desc);

revoke all on public.letter_verifications from anon, authenticated;
grant select, insert, update, delete on public.letter_verifications to service_role;
alter table public.letter_verifications enable row level security;
