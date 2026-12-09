-- A third kind of capital notice a fund holding sends: a REFUND of contributed capital.
--
-- Some managers hand capital back and take it off the LP's contributions instead of distributing it:
-- an over-call returned weeks later, or a close that was resized. Their own statements then show
-- contributions net of it and no distribution. Recorded as a distribution, the register overstated
-- contributed, distributed and DPI by the same amount, though cost and NAV came out right.
--
-- A refund nets contributed down (and so unfunded up), is never a distribution, and books as an
-- investment row with a negative cost: Dr Cash / Cr Investment, nothing realized
-- (lib/portfolio/fof-register.ts). It carries no purposes, no character and nothing recallable.
-- No data changes here: an existing distribution is re-labelled through convertNoticeToRefund
-- (lib/portfolio/fund-register-write.ts), one notice at a time.

alter table public.fund_capital_events
  drop constraint if exists fund_capital_events_kind_check;
alter table public.fund_capital_events
  add constraint fund_capital_events_kind_check check (kind in ('call', 'distribution', 'refund'));

comment on column public.fund_capital_events.kind is
  'call: capital paid in. distribution: money back out. refund: contributed capital handed back, which '
  'lowers contributed rather than counting as a distribution.';
