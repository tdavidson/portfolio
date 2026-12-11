-- Linked in-kind proceeds.
--
-- When an exit is paid in an asset rather than cash (stock in an acquisition, tokens or stablecoins
-- returned by a fund), the exit records proceeds in kind and the asset received is recorded as an
-- investment paid in kind (both settle through 1360). The receipt can now name the exit it came
-- from. Linked, the value is counted once across the fund: the exited holding is credited with it
-- (its MOIC and IRR), the received holding carries it as basis, and neither counts it as new money
-- invested or as cash realized in the fund's totals (lib/investments.ts computeSummary).
--
--   in_kind_from_txn_id  on the receiving investment: the proceeds row it was paid from.
--   in_kind_rolled       on the proceeds row: how much of its in-kind consideration linked receipts
--                        have taken. Kept by the trigger below; never written by hand.
--
-- Idempotent: safe to paste again.

alter table public.investment_transactions
  add column if not exists in_kind_from_txn_id uuid references public.investment_transactions(id) on delete set null,
  add column if not exists in_kind_rolled numeric(20, 2) not null default 0;

create index if not exists investment_transactions_in_kind_from_idx
  on public.investment_transactions (in_kind_from_txn_id)
  where in_kind_from_txn_id is not null;

comment on column public.investment_transactions.in_kind_from_txn_id is
  'On an investment paid in kind: the proceeds (exit) row whose in-kind consideration paid for it.';
comment on column public.investment_transactions.in_kind_rolled is
  'On a proceeds row: the part of its in-kind consideration taken by linked receipts. Maintained by trigger.';

create or replace function public.sync_in_kind_rolled()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[] := '{}';
begin
  if tg_op in ('UPDATE', 'DELETE') and old.in_kind_from_txn_id is not null then
    v_ids := v_ids || old.in_kind_from_txn_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.in_kind_from_txn_id is not null then
    v_ids := v_ids || new.in_kind_from_txn_id;
  end if;
  if array_length(v_ids, 1) is not null then
    update public.investment_transactions s
       set in_kind_rolled = coalesce((
             select sum(coalesce(r.consideration_in_kind, 0))
               from public.investment_transactions r
              where r.in_kind_from_txn_id = s.id
           ), 0)
     where s.id = any(v_ids);
  end if;
  return null;
end;
$$;

revoke execute on function public.sync_in_kind_rolled() from anon, authenticated, public;

drop trigger if exists investment_transactions_in_kind_rolled on public.investment_transactions;
create trigger investment_transactions_in_kind_rolled
  after insert or delete or update of in_kind_from_txn_id, consideration_in_kind
  on public.investment_transactions
  for each row execute function public.sync_in_kind_rolled();
