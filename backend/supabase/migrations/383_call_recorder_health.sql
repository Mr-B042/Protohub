-- Call recorder health + marked moments (Bright, 7 Dec 2026).
-- Each phone with the recorder checks in every few minutes, so leaders see
-- whose recorder is off (or whose phone went quiet) and get an alert.

create table if not exists public.call_recorder_phones (
  user_id           uuid primary key references public.users(id) on delete cascade,
  org_id            uuid not null references public.organizations(id) on delete cascade,
  user_name         text not null default '',
  device            text not null default '',
  android_version   text not null default '',
  app_version       text not null default '',
  recorder_on       boolean not null default false,  -- the Accessibility switch
  switched_on       boolean not null default true,   -- recording not turned off on the phone
  mic_ok            boolean not null default false,
  phone_ok          boolean not null default false,
  call_log_ok       boolean not null default false,
  battery_ok        boolean,                         -- null: app too old to tell
  autostart_done    boolean not null default false,  -- the rep said they allowed auto-start
  waiting           integer not null default 0,
  failed            integer not null default 0,
  last_error        text,
  last_recording_at timestamptz,
  checked_at        timestamptz not null default now(),
  first_seen_at     timestamptz not null default now()
);
create index if not exists call_recorder_phones_org on public.call_recorder_phones (org_id);
alter table public.call_recorder_phones enable row level security;

-- One alert per person, per problem, per day.
create table if not exists public.call_recorder_alerts (
  org_id  uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  day     date not null,
  kind    text not null,
  sent_at timestamptz not null default now(),
  primary key (org_id, user_id, day, kind)
);
alter table public.call_recorder_alerts enable row level security;

-- Marked moments: a leader drops a note at a point in a call; the rep sees it.
create table if not exists public.call_recording_marks (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references public.organizations(id) on delete cascade,
  recording_id    uuid not null references public.call_recordings(id) on delete cascade,
  at_seconds      numeric(8,1) not null check (at_seconds >= 0),
  note            text not null check (char_length(note) between 1 and 500),
  created_by      uuid references public.users(id) on delete set null,
  created_by_name text not null default '',
  created_at      timestamptz not null default now()
);
create index if not exists call_recording_marks_recording on public.call_recording_marks (recording_id, at_seconds);
alter table public.call_recording_marks enable row level security;
