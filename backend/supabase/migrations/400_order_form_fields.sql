-- Per-product order form fields + form language (Bright, 25 Dec 2026).
-- A product's form can be shorter than the org-wide "Form fields & validation"
-- settings (e.g. DR Congo Edge Brusher Max: no email, no WhatsApp, address
-- optional) without changing any other product. A key missing from
-- form_field_overrides means "Inherit" the org setting, so every existing
-- product behaves exactly as before and no backfill is needed.
--   keys: showEmail, emailRequired, showWhatsapp, whatsappRequired, addressRequired, cityRequired (true/false)
-- form_language: the customer-facing language of the public order form ('en' | 'fr').
--   The form's lang=fr URL parameter wins when present.
-- Rollback: revert the PR, then
--   alter table public.products drop column form_field_overrides, drop column form_language;
alter table public.products
  add column if not exists form_field_overrides jsonb not null default '{}'::jsonb,
  add column if not exists form_language text not null default 'en';

do $$ begin
  alter table public.products add constraint products_form_language_check check (form_language in ('en', 'fr'));
exception when duplicate_object then null; end $$;
