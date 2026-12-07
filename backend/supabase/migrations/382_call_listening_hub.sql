-- Call Listening hub (Bright, 7 Dec 2026): leaders listen to recorded calls,
-- see who has heard each one, and score it. A score is a Rep Coaching call
-- review (sales_call_reviews), so it shows in Rep Coaching with no extra step.

-- Who has listened to which recording.
create table if not exists public.call_recording_listens (
  recording_id uuid not null references public.call_recordings(id) on delete cascade,
  user_id      uuid not null references public.users(id) on delete cascade,
  org_id       uuid not null references public.organizations(id) on delete cascade,
  user_name    text not null default '',
  first_at     timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  primary key (recording_id, user_id)
);
create index if not exists call_recording_listens_org on public.call_recording_listens (org_id, recording_id);
alter table public.call_recording_listens enable row level security;

-- A review can point at the recording it is about. The review stays when the
-- recording is deleted after 60 days.
alter table public.sales_call_reviews
  add column if not exists recording_id uuid references public.call_recordings(id) on delete set null;
create index if not exists sales_call_reviews_recording on public.sales_call_reviews (recording_id) where recording_id is not null;
