-- Batches → Upload on TagMango: after each session its Zoom recording becomes a chapter "Day N" on a TagMango course,
-- in a new section "Day N" (mode section) or in one named section (mode chapter). Day N counts the sessions that happened
-- (had a recording). Chapters are free. The tagmango function does the work (every minute); each part is one row below.
alter table public.webinars add column if not exists tagmango_course_id uuid references public.tm_courses(id) on delete set null;
alter table public.webinars add column if not exists tagmango_mode text not null default 'section';
alter table public.webinars add column if not exists tagmango_section text;
alter table public.webinars add column if not exists tagmango_prefix text;
do $$ begin
  alter table public.webinars add constraint webinars_tagmango_mode_check check (tagmango_mode in ('section', 'chapter'));
exception when duplicate_object then null; end $$;

create table if not exists public.batch_tm_uploads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  webinar_id uuid not null references public.webinars(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  recording_id uuid references public.meeting_recordings(id) on delete set null,
  part int not null default 1,
  day_no int,
  title text,
  status text not null default 'pending' check (status in ('pending', 'done', 'error', 'no_recording')),
  course_ref text,
  module_ref text,
  chapter_ref text,
  error text,
  tries int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, part)
);
create index if not exists batch_tm_uploads_webinar on public.batch_tm_uploads (webinar_id);
alter table public.batch_tm_uploads enable row level security;
drop policy if exists "batch_tm_uploads: read" on public.batch_tm_uploads;
create policy "batch_tm_uploads: read" on public.batch_tm_uploads for select to authenticated using (private.is_member(tenant_id) or private.is_platform_owner());

-- Retry (the session's panel): its failed parts are tried again on the next run
create or replace function public.batch_tm_retry(p_event uuid)
returns int language plpgsql security definer set search_path to '' as $$
declare t uuid; n int;
begin
  select tenant_id into t from public.events where id = p_event;
  if t is null then raise exception 'Session not found.'; end if;
  if not (private.has_permission(t, 'webinars', 'edit') or coalesce(private.my_level(t), 99) <= 1 or private.is_platform_owner()) then
    raise exception 'Only someone who can edit webinars can retry.';
  end if;
  update public.batch_tm_uploads set status = 'pending', error = null, tries = 0, updated_at = now() where event_id = p_event and status in ('error', 'no_recording');
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function public.batch_tm_retry(uuid) to authenticated;
