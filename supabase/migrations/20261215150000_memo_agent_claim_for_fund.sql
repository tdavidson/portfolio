-- Claim the next pending memo-agent job of ONE fund.
--
-- The memo-agent worker now also runs inside a member's own request, right after the job they
-- queued (lib/memo-agent/start.ts), and from the deal page's "Start now". Those runs must only
-- take their own fund's jobs; the global memo_agent_claim_next_job stays for the cron worker,
-- which drains the whole queue.
--
-- Same locking as the global claim (`for update skip locked`), so a fund-scoped run and the cron
-- worker never take the same job. Until this migration is applied the app falls back to the
-- global claim and logs a warning (lib/memo-agent/worker.ts), so the order of deploy and push
-- does not matter.

create or replace function public.memo_agent_claim_next_job_for_fund(p_fund_id uuid)
returns memo_agent_jobs
language plpgsql
security definer
set search_path = public
as $$
declare
  claimed memo_agent_jobs%rowtype;
begin
  update memo_agent_jobs
  set status = 'running',
      started_at = now(),
      attempts = attempts + 1,
      lock_version = lock_version + 1
  where id = (
    select id from memo_agent_jobs
    where status = 'pending'
      and fund_id = p_fund_id
    order by enqueued_at asc
    limit 1
    for update skip locked
  )
  returning * into claimed;
  return claimed;
end;
$$;

-- SECURITY DEFINER and returns a full row past RLS: service role only, as for the global claim
-- (20260509000002_memo_agent_jobs_lockdown.sql).
revoke execute on function public.memo_agent_claim_next_job_for_fund(uuid) from public;
revoke execute on function public.memo_agent_claim_next_job_for_fund(uuid) from anon;
revoke execute on function public.memo_agent_claim_next_job_for_fund(uuid) from authenticated;
grant execute on function public.memo_agent_claim_next_job_for_fund(uuid) to service_role;
