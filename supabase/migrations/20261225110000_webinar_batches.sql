-- Batches (Parikshit, then Amiett): a recurring Zoom meeting for the same people every session, made like a webinar
-- (all sessions up front, course students / registrations, reminder workflow). TagMango: only which service, for now.
alter table public.webinars add column if not exists is_batch boolean not null default false;
alter table public.webinars add column if not exists tagmango_upload boolean not null default false;
alter table public.webinars add column if not exists tagmango_service_id uuid references public.products(id) on delete set null;
