-- Call recordings added by hand (Bright, 6 Dec 2026).
-- iPhones cannot be recorded by the Protohub app, so iPhone reps record the call
-- with the iPhone's own record button and add the file to the order or cart.
-- Those rows are marked matched_by = 'added'. The iPhone saves other audio types
-- too, so the bucket takes the common ones.

alter table public.call_recordings drop constraint if exists call_recordings_matched_by_check;
alter table public.call_recordings add constraint call_recordings_matched_by_check
  check (matched_by in ('rep_order', 'rep_cart', 'order', 'cart', 'added'));

update storage.buckets
set allowed_mime_types = array[
  'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/mp3',
  'audio/wav', 'audio/x-wav', 'audio/x-caf', 'audio/webm', 'audio/ogg', 'audio/3gpp', 'audio/amr'
]
where id = 'call-recordings';
