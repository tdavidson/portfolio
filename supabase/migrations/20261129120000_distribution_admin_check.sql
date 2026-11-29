-- The last check of the administrator's distribution file against a declared distribution: the
-- totals, each partner's difference and its likely causes, who ran it and when. One per
-- distribution, replaced by the next run; the audit trail keeps that a check ran. Nothing is gated
-- on it: it shows beside the sign-off on the Capital accounts page and over MCP.
--
-- A new column on an existing table: it takes the table's grants and row policies as they are.
-- Idempotent: safe to paste twice.

alter table public.distributions add column if not exists admin_check jsonb;

comment on column public.distributions.admin_check is
  'Last comparison of the administrator''s distribution file with this distribution (lib/accounting/distribution-admin-check.ts). Null = never checked.';
