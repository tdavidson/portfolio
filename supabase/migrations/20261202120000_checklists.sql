-- Checklists (docs/spec/checklists.md): a fund's own list of controls for a recurring piece of
-- fund operations (a period close, a capital call, a distribution, a quarter's LP statements, an LP
-- letter), worked item by item by people and assistants, and approved by a reviewer.
--
--   checklist_templates  the fund's templates, one per kind of record, versioned on every save
--   checklists           a template's items copied onto one record (a call, a vehicle's quarter, ...)
--   checklist_items      each item's status, note, evidence, automatic check result, and who did it
--
-- Service role only, like statement_reviews: a checklist's access follows its record's area
-- (accounting for a close, LP capital for calls, distributions and statements, LP relations for a
-- letter), which a grant cannot express, so only the checklist routes and tools read and write
-- these tables (lib/checklists), and they check the area themselves.
--
-- Idempotent: safe to paste twice.

create table if not exists public.checklist_templates (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  record_type text not null check (record_type in ('period_close', 'capital_call', 'distribution', 'lp_statements', 'lp_letter')),
  name text not null check (length(name) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  -- [{ "key": "...", "label": "...", "control": "...", "evidence": "...", "how_to": "...",
  --    "auto_check": "period_closed" | null, "required": false }]
  items jsonb not null default '[]'::jsonb,
  -- Bumped on every save. A checklist keeps the version it was started from.
  version int not null default 1,
  -- Start this checklist on every new record of its type (a call issued, a distribution declared).
  auto_attach boolean not null default false,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists checklist_templates_name_idx
  on public.checklist_templates (fund_id, record_type, lower(name)) where archived_at is null;

create table if not exists public.checklists (
  id uuid primary key default gen_random_uuid(),
  fund_id uuid not null references public.funds(id) on delete cascade,
  template_id uuid references public.checklist_templates(id) on delete set null,
  template_name text not null,
  template_version int not null,
  record_type text not null check (record_type in ('period_close', 'capital_call', 'distribution', 'lp_statements', 'lp_letter')),
  -- What the checklist is on: the record's id (a call, a distribution, a letter), or for a close
  -- or a quarter's statements, the vehicle and the period end. subject_key is one of those, as text.
  subject_key text not null,
  subject_id uuid,
  vehicle_id uuid references public.fund_vehicles(id) on delete cascade,
  period_end date,
  title text not null,
  status text not null default 'open' check (status in ('open', 'approved', 'declined')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_comment text,
  -- The reviewer also worked items, because nobody else in the fund could approve it.
  self_approved boolean not null default false,
  -- Items still open when it was approved (the reviewer was warned and went ahead).
  open_at_approval int not null default 0,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists checklists_subject_template_idx
  on public.checklists (fund_id, template_id, subject_key) where template_id is not null;
create index if not exists checklists_subject_idx on public.checklists (fund_id, record_type, subject_key);
create index if not exists checklists_status_idx on public.checklists (fund_id, status, created_at desc);

create table if not exists public.checklist_items (
  id uuid primary key default gen_random_uuid(),
  checklist_id uuid not null references public.checklists(id) on delete cascade,
  fund_id uuid not null references public.funds(id) on delete cascade,
  position int not null default 0,
  item_key text not null,
  label text not null,
  control text not null default '',
  evidence_expected text not null default '',
  how_to text not null default '',
  auto_check text,
  required boolean not null default false,
  status text not null default 'open' check (status in ('open', 'done', 'not_applicable', 'flagged')),
  -- Why it is not applicable or flagged, or what was checked.
  note text,
  -- [{ "kind": "text" | "link" | "record" | "document", "value": "...", "label": "..." }]
  evidence jsonb not null default '[]'::jsonb,
  -- The automatic check's last result: { "passed": bool, "summary": "...", "ranAt": "..." }
  check_result jsonb,
  done_by uuid references auth.users(id) on delete set null,
  -- web, mcp or api for a person or their assistant; automatic for a built-in check.
  done_via text check (done_via in ('web', 'mcp', 'api', 'automatic')),
  done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (checklist_id, item_key)
);

create index if not exists checklist_items_checklist_idx on public.checklist_items (checklist_id, position);

revoke all on public.checklist_templates from anon, authenticated;
revoke all on public.checklists from anon, authenticated;
revoke all on public.checklist_items from anon, authenticated;
grant select, insert, update, delete on public.checklist_templates to service_role;
grant select, insert, update, delete on public.checklists to service_role;
grant select, insert, update, delete on public.checklist_items to service_role;
alter table public.checklist_templates enable row level security;
alter table public.checklists enable row level security;
alter table public.checklist_items enable row level security;

comment on table public.checklist_templates is
  'A fund''s checklist templates: the controls for one kind of record, each with its evidence, how to complete it and an optional automatic check.';
comment on table public.checklists is
  'A checklist on one record (a close, a call, a distribution, a quarter''s statements, a letter), from a template version, with its review.';
comment on table public.checklist_items is
  'One checklist item: its status, note, evidence, automatic check result, and who completed it through which door.';
