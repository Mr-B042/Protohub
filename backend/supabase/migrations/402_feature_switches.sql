-- Speed switches (Phase 3A, 28 Dec 2026; approved by Bright and Luna).
-- Owner-only on/off switches for speed changes rolled out slowly. Every switch
-- is off unless a row here says on. No customer data.
-- Rollback: drop table public.feature_switches; (every switch then reads as off).
create table if not exists public.feature_switches (
  org_id uuid not null references public.organizations(id) on delete cascade,
  key text not null,
  enabled boolean not null default false,
  updated_by uuid,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  primary key (org_id, key)
);
alter table public.feature_switches enable row level security;
