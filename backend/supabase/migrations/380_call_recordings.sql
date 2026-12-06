-- Call recordings (Bright, 6 Dec 2026) - step 1 of "Cube ACR in Protohub".
-- The Android app records a rep's phone call; if the number belongs to an
-- order or cart in Protohub, the recording is uploaded and linked to it.
-- Calls to numbers that are not customers never leave the phone.
-- Leaders (Owner, Admin, Manager, Head of Sales) hear every call; a rep hears
-- only their own. Recordings are deleted after 60 days.

create table if not exists public.call_recordings (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations(id) on delete cascade,
  -- The customer's branch (from the matched order/cart), so branch scoping works.
  branch_id        uuid not null references public.branches(id) on delete restrict,
  rep_id           uuid references public.users(id) on delete set null,
  rep_name         text not null default '',
  -- What the phone saw: the other number, as Protohub saves numbers (080...).
  phone            text not null,
  direction        text check (direction in ('in', 'out')),
  started_at       timestamptz not null,
  duration_seconds integer not null default 0 check (duration_seconds >= 0),
  bytes            integer not null default 0 check (bytes >= 0),
  method           text,
  device           text,
  -- What it is linked to. One of the two is always set (customers only).
  order_id         text references public.orders(id) on delete set null,
  cart_id          text references public.abandoned_carts(id) on delete set null,
  matched_by       text not null check (matched_by in ('rep_order', 'rep_cart', 'order', 'cart')),
  storage_path     text not null,
  status           text not null default 'uploading' check (status in ('uploading', 'ready')),
  -- The phone's own file name: the same recording is never stored twice.
  client_key       text not null,
  created_at       timestamptz not null default now(),
  delete_after     timestamptz not null default (now() + interval '60 days')
);

create unique index if not exists call_recordings_client_key on public.call_recordings (org_id, rep_id, client_key);
create index if not exists call_recordings_order on public.call_recordings (org_id, order_id, started_at desc) where order_id is not null;
create index if not exists call_recordings_cart on public.call_recordings (org_id, cart_id, started_at desc) where cart_id is not null;
create index if not exists call_recordings_rep on public.call_recordings (org_id, rep_id, started_at desc);
create index if not exists call_recordings_delete_after on public.call_recordings (delete_after);

alter table public.call_recordings enable row level security;

-- Recording paused for a rep. Only leaders change it; the rep's app reads it.
create table if not exists public.call_recording_pauses (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  user_id     uuid not null references public.users(id) on delete cascade,
  paused      boolean not null default true,
  changed_by  text not null default '',
  changed_at  timestamptz not null default now(),
  primary key (org_id, user_id)
);

alter table public.call_recording_pauses enable row level security;

-- Audio files: private bucket, played through short-lived signed links only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('call-recordings', 'call-recordings', false, 26214400, array['audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac'])
on conflict (id) do nothing;
