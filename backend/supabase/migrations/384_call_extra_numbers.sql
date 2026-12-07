-- Customers' other numbers (Bright, 7 Dec 2026): many customers call from one
-- number and WhatsApp from another. Calls already match an order or cart's
-- phone AND whatsapp; a number on neither is added here when a rep puts a
-- recording on the right customer by hand, so later calls from it match too.
create table if not exists public.call_extra_numbers (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organizations(id) on delete cascade,
  phone_core text not null,           -- last 10 digits (Nigeria) or 9 (other countries)
  order_id   text,
  cart_id    text,
  added_by   uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((order_id is null) <> (cart_id is null))
);
create unique index if not exists call_extra_numbers_once on public.call_extra_numbers (org_id, phone_core, coalesce(order_id, ''), coalesce(cart_id, ''));
create index if not exists call_extra_numbers_lookup on public.call_extra_numbers (org_id, phone_core);
alter table public.call_extra_numbers enable row level security;

-- Calls are now matched on the WhatsApp number too.
create index if not exists orders_org_whatsapp on public.orders (org_id, whatsapp) where whatsapp is not null and whatsapp <> '';
create index if not exists abandoned_carts_org_whatsapp on public.abandoned_carts (org_id, whatsapp) where whatsapp is not null and whatsapp <> '';
