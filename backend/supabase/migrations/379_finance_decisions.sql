-- Finance & Accounting › Financial Decision Center (Bright's spec §9.7, 6 Dec 2026).
-- Each recommendation the page makes has a stable key (kind:subject:week). When
-- management acts on one, its status, who, when, why and the expected / actual
-- outcome are kept here so Protohub can learn which decisions worked.
-- Records only: no money or stock moves from here.

create table if not exists public.finance_decisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  decision_key text not null,
  title text not null default '',
  subject text not null default '',
  priority text not null default 'medium' check (priority in ('critical', 'high', 'medium', 'low')),
  status text not null default 'new' check (status in ('new', 'under_review', 'approved', 'in_progress', 'completed', 'dismissed')),
  reason text not null default '',
  expected_outcome text not null default '',
  actual_outcome text not null default '',
  evidence text not null default '',
  decided_by uuid,
  decided_by_name text not null default '',
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (branch_id, decision_key)
);
create index if not exists finance_decisions_branch_idx on public.finance_decisions (branch_id, decided_at desc);
alter table public.finance_decisions enable row level security;
drop policy if exists finance_decisions_select on public.finance_decisions;
create policy finance_decisions_select on public.finance_decisions for select using (org_id = private.auth_org_id());
