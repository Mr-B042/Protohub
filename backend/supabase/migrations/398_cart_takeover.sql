-- One switch per branch (Bright, 24 Dec 2026): send EVERY abandoned cart to one
-- chosen person (an Admin or Manager) instead of the Sales Rep rotation. Off =
-- the rotation as before. The person is remembered while the switch is off.
alter table public.cart_assignment_settings
  add column if not exists takeover_enabled boolean not null default false,
  add column if not exists takeover_user_id uuid references public.users(id) on delete set null;
