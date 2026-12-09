-- Weekly digest: a Monday email to each member who opts in (lib/digest/weekly.ts).
--
-- The choice lives with the member's other notification preferences. last_digest_sent_on makes a
-- second run on the same Monday send nothing. The daily tick starts the weekly-digest worker only
-- on Mondays and only when someone has opted in.

alter table public.note_notification_preferences
  add column if not exists weekly_digest boolean not null default false,
  add column if not exists last_digest_sent_on date;

create index if not exists note_notification_preferences_weekly_digest
  on public.note_notification_preferences (fund_id)
  where weekly_digest = true;
