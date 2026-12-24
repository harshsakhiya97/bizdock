-- Video Editing: the assigned date and the deadline get a time too (only adds columns).
-- assigned_on / deadline stay as the India date of these, so points, targets and filters work as before.
alter table public.ve_videos add column if not exists assigned_at timestamptz;
alter table public.ve_videos add column if not exists deadline_at timestamptz;

create or replace function private.ve_video_times()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.assigned_at is not null then new.assigned_on := (new.assigned_at at time zone 'Asia/Kolkata')::date; end if;
  if new.deadline_at is not null then new.deadline := (new.deadline_at at time zone 'Asia/Kolkata')::date;
  elsif tg_op = 'UPDATE' and old.deadline_at is not null and new.deadline_at is null then new.deadline := null; end if;
  return new;
end $$;

drop trigger if exists ve_video_times on public.ve_videos;
create trigger ve_video_times before insert or update on public.ve_videos
  for each row execute function private.ve_video_times();

-- the submitted time too: stamped when submitted_on is set (by ve_video_before), cleared with it
alter table public.ve_videos add column if not exists submitted_at timestamptz;

create or replace function private.ve_video_times()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.assigned_at is not null then new.assigned_on := (new.assigned_at at time zone 'Asia/Kolkata')::date; end if;
  if new.deadline_at is not null then new.deadline := (new.deadline_at at time zone 'Asia/Kolkata')::date;
  elsif tg_op = 'UPDATE' and old.deadline_at is not null and new.deadline_at is null then new.deadline := null; end if;
  if new.submitted_on is null then new.submitted_at := null;
  elsif tg_op = 'INSERT' or old.submitted_on is null then new.submitted_at := coalesce(new.submitted_at, now()); end if;
  return new;
end $$;

-- a yearly target too (Amiett: 1200)
alter table public.ve_targets add column if not exists yearly numeric not null default 0;
update public.ve_targets set yearly = 1200 where tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and yearly = 0;
