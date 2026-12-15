-- Win back or not (Bright, 15 Dec 2026): every Failed or Cancelled order can be
-- sorted into "we can win this customer back" or "we can't", with the reason,
-- a note, and who decided and when. Closed Orders shows the split with money;
-- "can't win back" orders leave the Recovery work queue and candidates.
alter table public.orders add column if not exists win_back text
  check (win_back is null or win_back in ('can_win', 'cannot_win'));
alter table public.orders add column if not exists win_back_reason text;
alter table public.orders add column if not exists win_back_note text;
alter table public.orders add column if not exists win_back_by uuid references public.users(id) on delete set null;
alter table public.orders add column if not exists win_back_by_name text;
alter table public.orders add column if not exists win_back_at timestamptz;
create index if not exists orders_win_back_idx on public.orders (org_id, win_back) where win_back is not null;
