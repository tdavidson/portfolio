-- Undo scripts/demo-seed/demo-features-2026.ts in the demo fund.
--
-- The distribution is not removed here: its declaration and payment are posted entries, so void it
-- in the app first (Distributions → the 2026-11-13 distribution → Void, or void_distribution), then
-- void the payment entry dated 2026-11-20 from the journal. Everything else is plain rows.

begin;

-- 5. Statement reviews (Fund I Q3 2026, Fund II Q2 2026) and 4. Fund I's review settings.
delete from public.statement_reviews
 where fund_id = 'e2dfd2bf-ced3-4647-8277-096e616a6eab'
   and ((vehicle_id = '061ee98b-cea1-465e-a73c-d597df4afaba' and period_end = '2026-09-30')
     or (vehicle_id = 'd73f3df5-5a2f-4c34-b431-e6c8d71fd4e9' and period_end = '2026-06-30'));
delete from public.statement_review_settings
 where fund_id = 'e2dfd2bf-ced3-4647-8277-096e616a6eab'
   and vehicle_id = '061ee98b-cea1-465e-a73c-d597df4afaba';

-- 2. Recurring entries (their lines cascade).
delete from public.accounting_schedules
 where fund_id = 'e2dfd2bf-ced3-4647-8277-096e616a6eab'
   and name in ('Accrue the annual audit fee', 'Accrue the administrator''s fee');

-- 1. Fee periods (their lines cascade) and the schedule. The linked fee entries stay: they were
-- on the books before the seed.
delete from public.management_fee_periods
 where fund_id = 'e2dfd2bf-ced3-4647-8277-096e616a6eab';
update public.vehicle_accounting_settings
   set fee_schedule = null, updated_at = now()
 where fund_id = 'e2dfd2bf-ced3-4647-8277-096e616a6eab';

commit;
