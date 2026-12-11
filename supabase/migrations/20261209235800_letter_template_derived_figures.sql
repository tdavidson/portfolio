-- The calculations a fund's LP letters may make from figures their sources state
-- (lib/letter-verification/derived.ts): multiple, percent_change, share, sum, difference.
-- Empty, the default, allows none: a letter states only figures its sources state, as before.
-- The writer is told the list, and verification reports each derived figure as a warning to check.

alter table public.lp_letter_templates
  add column if not exists derived_figures text[] not null default '{}';

alter table public.lp_letter_templates
  drop constraint if exists lp_letter_templates_derived_figures_known;
alter table public.lp_letter_templates
  add constraint lp_letter_templates_derived_figures_known
  check (derived_figures <@ array['multiple', 'percent_change', 'share', 'sum', 'difference']::text[]);
