-- Video Editing team module (Amiett: Video Editing menu; workspace flag via extra_pages).
-- Videos are given like tasks; points come from the final video length (point tables per video type, kept by version);
-- targets (day / week / mid-month / month), reminders as in-app notifications. Add-only.
-- Who sees what (enforced here, not only in the app):
--   leads of the Video Editing team, the Owner, Admin / HR and support: everyone
--   everyone else: only the videos given to them (or that they gave)

-- ---------- settings, editors, video types, point tables, targets ----------
create table if not exists public.ve_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  team_id uuid references public.work_teams(id),
  next_no integer not null default 1,
  updated_at timestamptz not null default now()
);

create table if not exists public.ve_editors (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.tenant_members(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, member_id)
);

create table if not exists public.ve_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text,
  name text not null,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

-- a point table: its rows with the same effective_from are one version; a video uses the version in force on its done date
create table if not exists public.ve_slabs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  type_id uuid not null references public.ve_types(id),
  effective_from date not null,
  up_to_sec integer not null check (up_to_sec > 0),
  points numeric(6,2) not null check (points >= 0),
  created_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  unique (type_id, effective_from, up_to_sec)
);
create index if not exists ve_slabs_type on public.ve_slabs (type_id, effective_from);

create table if not exists public.ve_targets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  effective_from date not null,
  daily numeric(6,2) not null,
  weekly numeric(6,2) not null,
  mid_month numeric(6,2) not null,
  monthly numeric(6,2) not null,
  created_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  unique (tenant_id, effective_from)
);

-- ---------- the videos (work given like tasks) ----------
create table if not exists public.ve_videos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  task_no integer,
  title text not null,
  project text,
  type_id uuid not null references public.ve_types(id),
  priority text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  assigned_to uuid not null references public.tenant_members(id),
  assigned_by uuid references public.tenant_members(id),
  assigned_on date not null default ((now() at time zone 'Asia/Kolkata')::date),
  deadline date,
  est_sec integer check (est_sec is null or est_sec >= 0),
  raw_sec integer check (raw_sec is null or raw_sec >= 0),
  final_sec integer check (final_sec is null or final_sec >= 0),
  editing_status text not null default 'not_started' check (editing_status in ('not_started', 'in_progress', 'completed')),
  submission_status text not null default 'pending' check (submission_status in ('pending', 'submitted', 'quality_check')),
  approval_status text not null default 'pending' check (approval_status in ('pending', 'approved', 'revision')),
  done_on date,
  submitted_on date,
  points numeric(6,2),
  points_manual boolean not null default false,
  notes text,
  archived_at timestamptz,
  archived_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ve_videos_tenant on public.ve_videos (tenant_id, assigned_to);
create index if not exists ve_videos_done on public.ve_videos (tenant_id, done_on);

-- correction history: every change to a video, who and when
create table if not exists public.ve_changes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  video_id uuid not null references public.ve_videos(id),
  field text not null,
  old_value text,
  new_value text,
  changed_by uuid references public.tenant_members(id),
  changed_at timestamptz not null default now()
);
create index if not exists ve_changes_video on public.ve_changes (video_id, changed_at);
create index if not exists ve_changes_tenant on public.ve_changes (tenant_id, changed_at);

-- in-app notifications (the bell): one row per person
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.tenant_members(id),
  kind text not null,
  title text not null,
  body text,
  link text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists notifications_member on public.notifications (member_id, created_at desc);
create unique index if not exists notifications_dedupe on public.notifications (member_id, dedupe_key) where dedupe_key is not null;

-- ---------- who is who ----------
create or replace function private.ve_in_team(t uuid, m uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.ve_settings s join public.work_teams wt on wt.id = s.team_id
    where s.tenant_id = t and (
      exists (select 1 from public.tenant_members tm where tm.id = m and tm.tenant_id = t and tm.status = 'active' and tm.role_id = wt.role_id)
      or exists (select 1 from public.work_team_members l where l.team_id = wt.id and l.member_id = m and l.retired_at is null)))
$$;

create or replace function private.ve_is_lead(t uuid, m uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.ve_settings s join public.work_teams wt on wt.id = s.team_id
    where s.tenant_id = t and (
      exists (select 1 from public.work_team_members l where l.team_id = wt.id and l.member_id = m and l.is_lead and l.retired_at is null)
      or exists (select 1 from public.tenant_members tm where tm.id = m and tm.tenant_id = t and tm.status = 'active' and tm.role_id = wt.role_id and tm.is_team_lead)))
$$;

-- the person logged in sees the whole team: a Video Editing lead, the Owner, Admin / HR or support
create or replace function private.ve_lead(t uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select private.is_staff(t) or private.ve_is_lead(t, private.my_member_id(t))
$$;

-- ---------- points ----------
-- the points for a length: the first row of the table version in force on that day whose "up to" covers it;
-- longer than the table: its last value. No version yet on that day: the first version.
create or replace function private.ve_points_for(p_type uuid, p_sec integer, p_on date)
returns numeric language sql stable security definer set search_path to '' as $$
  with v as (
    select coalesce(
      (select max(effective_from) from public.ve_slabs where type_id = p_type and effective_from <= p_on),
      (select min(effective_from) from public.ve_slabs where type_id = p_type)) ef
  )
  select coalesce(
    (select s.points from public.ve_slabs s, v where s.type_id = p_type and s.effective_from = v.ef and s.up_to_sec >= p_sec order by s.up_to_sec limit 1),
    (select s.points from public.ve_slabs s, v where s.type_id = p_type and s.effective_from = v.ef order by s.up_to_sec desc limit 1))
$$;

create or replace function public.ve_points(p_type uuid, p_sec integer, p_on date default null)
returns numeric language sql stable security definer set search_path to '' as $$
  select private.ve_points_for(p_type, p_sec, coalesce(p_on, (now() at time zone 'Asia/Kolkata')::date))
  where exists (select 1 from public.ve_types y where y.id = p_type and private.is_member(y.tenant_id))
$$;

-- ---------- a video: number, done date, points, guards ----------
create or replace function private.ve_video_before()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  me uuid := private.my_member_id(new.tenant_id);
  lead boolean := (select auth.uid()) is null or private.ve_lead(new.tenant_id);
  today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if tg_op = 'INSERT' then
    update public.ve_settings set next_no = next_no + 1, updated_at = now() where tenant_id = new.tenant_id returning next_no - 1 into new.task_no;
    if new.assigned_by is null then new.assigned_by := me; end if;
    if not lead then
      if not private.ve_in_team(new.tenant_id, me) then raise exception 'Only the Video Editing team can give videos.'; end if;
      new.approval_status := 'pending';
      new.points_manual := false;
    end if;
  else
    new.task_no := old.task_no;
    new.tenant_id := old.tenant_id;
    if not lead then
      if new.assigned_to is distinct from old.assigned_to then raise exception 'Only a team lead can give this video to someone else.'; end if;
      if new.approval_status is distinct from old.approval_status then raise exception 'Only a team lead can approve or send back a video.'; end if;
      if new.points_manual is distinct from old.points_manual or (new.points_manual and new.points is distinct from old.points) then raise exception 'Only a team lead can change the points by hand.'; end if;
      if new.archived_at is distinct from old.archived_at then raise exception 'Only a team lead can delete a video.'; end if;
    end if;
  end if;
  -- the video must go to a tracked editor
  if (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and not exists (select 1 from public.ve_editors e where e.tenant_id = new.tenant_id and e.member_id = new.assigned_to and e.active) then
    raise exception 'Pick an editor of the Video Editing team.';
  end if;
  -- done: the day it was marked completed (needs the final length); back from completed: no longer done
  if new.editing_status = 'completed' then
    if new.final_sec is null then raise exception 'Add the final video length before marking it completed.'; end if;
    if tg_op = 'INSERT' or old.editing_status <> 'completed' or new.done_on is null then new.done_on := coalesce(new.done_on, today); end if;
  else
    new.done_on := null;
  end if;
  if new.submission_status <> 'pending' and (tg_op = 'INSERT' or old.submission_status = 'pending') then
    new.submitted_on := coalesce(new.submitted_on, today);
  elsif new.submission_status = 'pending' then
    new.submitted_on := null;
  end if;
  -- points: worked out from the point table in force on the done date (a lead may set them by hand)
  if new.done_on is null then
    if not new.points_manual then new.points := null; end if;
  elsif not new.points_manual then
    new.points := private.ve_points_for(new.type_id, new.final_sec, new.done_on);
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists ve_videos_before on public.ve_videos;
create trigger ve_videos_before before insert or update on public.ve_videos
  for each row execute function private.ve_video_before();

create or replace function private.ve_video_log()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  me uuid := private.my_member_id(new.tenant_id);
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
  f text;
begin
  foreach f in array array['title', 'project', 'type_id', 'priority', 'assigned_to', 'deadline', 'est_sec', 'raw_sec', 'final_sec',
                           'editing_status', 'submission_status', 'approval_status', 'done_on', 'points', 'points_manual', 'notes', 'archived_at'] loop
    if o -> f is distinct from n -> f then
      insert into public.ve_changes (tenant_id, video_id, field, old_value, new_value, changed_by)
      values (new.tenant_id, new.id, f, o ->> f, n ->> f, me);
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists ve_videos_log on public.ve_videos;
create trigger ve_videos_log after update on public.ve_videos
  for each row execute function private.ve_video_log();

-- ---------- access ----------
alter table public.ve_settings enable row level security;
alter table public.ve_editors enable row level security;
alter table public.ve_types enable row level security;
alter table public.ve_slabs enable row level security;
alter table public.ve_targets enable row level security;
alter table public.ve_videos enable row level security;
alter table public.ve_changes enable row level security;
alter table public.notifications enable row level security;

create policy "ve_settings: read" on public.ve_settings for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "ve_settings: add" on public.ve_settings for insert with check (private.ve_lead(tenant_id));
create policy "ve_settings: change" on public.ve_settings for update using (private.ve_lead(tenant_id)) with check (private.ve_lead(tenant_id));
create policy "ve_editors: read" on public.ve_editors for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "ve_editors: add" on public.ve_editors for insert with check (private.ve_lead(tenant_id));
create policy "ve_editors: change" on public.ve_editors for update using (private.ve_lead(tenant_id)) with check (private.ve_lead(tenant_id));
create policy "ve_types: read" on public.ve_types for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "ve_types: add" on public.ve_types for insert with check (private.ve_lead(tenant_id));
create policy "ve_types: change" on public.ve_types for update using (private.ve_lead(tenant_id)) with check (private.ve_lead(tenant_id));
create policy "ve_slabs: read" on public.ve_slabs for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "ve_slabs: add" on public.ve_slabs for insert with check (private.ve_lead(tenant_id));
create policy "ve_targets: read" on public.ve_targets for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "ve_targets: add" on public.ve_targets for insert with check (private.ve_lead(tenant_id));
create policy "ve_targets: change" on public.ve_targets for update using (private.ve_lead(tenant_id)) with check (private.ve_lead(tenant_id));

create policy "ve_videos: read" on public.ve_videos for select using (
  private.is_platform_owner() or (private.is_member(tenant_id) and (
    private.ve_lead(tenant_id) or assigned_to = private.my_member_id(tenant_id) or assigned_by = private.my_member_id(tenant_id))));
create policy "ve_videos: add" on public.ve_videos for insert with check (
  private.is_member(tenant_id) and (private.ve_lead(tenant_id) or (
    assigned_by = private.my_member_id(tenant_id) and private.ve_in_team(tenant_id, private.my_member_id(tenant_id)))));
create policy "ve_videos: change" on public.ve_videos for update
  using (private.is_member(tenant_id) and (private.ve_lead(tenant_id) or assigned_to = private.my_member_id(tenant_id)))
  with check (private.is_member(tenant_id) and (private.ve_lead(tenant_id) or assigned_to = private.my_member_id(tenant_id)));

create policy "ve_changes: read" on public.ve_changes for select using (private.is_platform_owner() or private.ve_lead(tenant_id));

create policy "notifications: read" on public.notifications for select using (member_id = private.my_member_id(tenant_id));
create policy "notifications: mark read" on public.notifications for update
  using (member_id = private.my_member_id(tenant_id)) with check (member_id = private.my_member_id(tenant_id));

grant select, insert, update on public.ve_settings, public.ve_editors, public.ve_types, public.ve_slabs, public.ve_targets, public.ve_videos to authenticated;
grant select on public.ve_changes to authenticated;
grant select, update on public.notifications to authenticated;

-- ---------- reads for the app ----------
-- the logged-in person and the Video Editing team: names, lead, tracked editor
create or replace function public.ve_people(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  lead boolean := private.ve_lead(p_tenant);
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return jsonb_build_object(
    'me', me,
    'lead', lead,
    'in_team', private.ve_in_team(p_tenant, me),
    'editor', exists (select 1 from public.ve_editors e where e.tenant_id = p_tenant and e.member_id = me and e.active),
    'team_id', (select team_id from public.ve_settings where tenant_id = p_tenant),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id,
        'name', coalesce(nullif(p.full_name, ''), u.email, 'Team member'),
        'lead', private.ve_is_lead(p_tenant, m.id),
        'in_team', private.ve_in_team(p_tenant, m.id),
        'editor', coalesce(e.active, false),
        'tracked_before', e.member_id is not null,
        'status', m.status) order by coalesce(nullif(p.full_name, ''), u.email))
      from public.tenant_members m
      left join public.profiles p on p.id = m.user_id
      left join auth.users u on u.id = m.user_id
      left join public.ve_editors e on e.tenant_id = p_tenant and e.member_id = m.id
      where m.tenant_id = p_tenant
        and (private.ve_in_team(p_tenant, m.id) or e.member_id is not null)
        -- an editor sees the team's names (to give a video to a teammate), not their numbers
        and (m.status = 'active' or e.member_id is not null)), '[]'::jsonb));
end $$;

-- the videos the person may see: every open one, and the rest given / done since p_since
create or replace function public.ve_videos_list(p_tenant uuid, p_since date)
returns setof public.ve_videos language plpgsql stable security definer set search_path to '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  lead boolean := private.ve_lead(p_tenant);
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
    select v.* from public.ve_videos v
    where v.tenant_id = p_tenant and v.archived_at is null
      and (lead or v.assigned_to = me or v.assigned_by = me)
      and (v.editing_status <> 'completed' or v.done_on >= p_since or v.assigned_on >= p_since)
    order by v.task_no desc;
end $$;

-- days off in a period: holidays (member_id null = everyone) and approved leave of the editors the person may see
create or replace function public.ve_offdays(p_tenant uuid, p_from date, p_to date)
returns table (member_id uuid, off_day date, portion numeric, reason text)
language plpgsql stable security definer set search_path to '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  lead boolean := private.ve_lead(p_tenant);
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
    select null::uuid, h.holiday_date, case when h.kind ilike 'half%' then 0.5 else 1 end::numeric, h.name
    from public.hr_holidays h
    where h.tenant_id = p_tenant and h.holiday_date between p_from and p_to
    union all
    select l.member_id, d::date, case when l.kind ilike 'half%' then 0.5 else 1 end::numeric, 'Leave'::text
    from public.hr_leaves l
    cross join generate_series(greatest(l.from_date, p_from), least(coalesce(l.to_date, l.from_date), p_to), interval '1 day') d
    where l.tenant_id = p_tenant and l.status = 'approved'
      and l.from_date <= p_to and coalesce(l.to_date, l.from_date) >= p_from
      and (lead or l.member_id = me)
      and exists (select 1 from public.ve_editors e where e.tenant_id = p_tenant and e.member_id = l.member_id);
end $$;

-- a video's history (leads)
create or replace function public.ve_history(p_tenant uuid, p_video uuid default null, p_since date default null)
returns table (id uuid, video_id uuid, task_no integer, title text, field text, old_value text, new_value text, changed_by uuid, changed_at timestamptz)
language plpgsql stable security definer set search_path to '' as $$
begin
  if not private.ve_lead(p_tenant) then raise exception 'Only the Video Editing team leads see the history.'; end if;
  return query
    select c.id, c.video_id, v.task_no, v.title, c.field, c.old_value, c.new_value, c.changed_by, c.changed_at
    from public.ve_changes c join public.ve_videos v on v.id = c.video_id
    where c.tenant_id = p_tenant
      and (p_video is null or c.video_id = p_video)
      and (p_since is null or c.changed_at >= p_since)
    order by c.changed_at desc
    limit 2000;
end $$;

revoke all on function public.ve_people(uuid), public.ve_videos_list(uuid, date), public.ve_offdays(uuid, date, date),
  public.ve_history(uuid, uuid, date), public.ve_points(uuid, integer, date) from public, anon;
grant execute on function public.ve_people(uuid), public.ve_videos_list(uuid, date), public.ve_offdays(uuid, date, date),
  public.ve_history(uuid, uuid, date), public.ve_points(uuid, integer, date) to authenticated;

-- ---------- reminders (in-app notifications) ----------
-- what a target becomes for one editor in a period: target × their working days ÷ the period's weekdays
-- (weekends never count; holidays and approved leave take days off)
create or replace function private.ve_expected(p_tenant uuid, p_member uuid, p_from date, p_to date, p_target numeric)
returns numeric language sql stable security definer set search_path to '' as $$
  with days as (
    select d::date as dy from generate_series(p_from, p_to, interval '1 day') d where extract(isodow from d) < 6
  ), offd as (
    select dd.dy, least(1, coalesce((select sum(case when h.kind ilike 'half%' then 0.5 else 1 end) from public.hr_holidays h where h.tenant_id = p_tenant and h.holiday_date = dd.dy), 0)
                          + coalesce((select sum(case when l.kind ilike 'half%' then 0.5 else 1 end) from public.hr_leaves l
                                      where l.tenant_id = p_tenant and l.member_id = p_member and l.status = 'approved'
                                        and dd.dy between l.from_date and coalesce(l.to_date, l.from_date)), 0)) o
    from days dd
  )
  select case when count(*) = 0 then 0 else round(p_target * (count(*) - coalesce(sum(o), 0)) / count(*), 1) end from offd
$$;

create or replace function private.ve_points_between(p_tenant uuid, p_member uuid, p_from date, p_to date)
returns numeric language sql stable security definer set search_path to '' as $$
  select coalesce(sum(points), 0) from public.ve_videos
  where tenant_id = p_tenant and assigned_to = p_member and archived_at is null and editing_status = 'completed' and done_on between p_from and p_to
$$;

-- one review: each editor below their expected points gets a notification; each lead gets the list
create or replace function private.ve_review(p_tenant uuid, p_kind text, p_from date, p_to date)
returns integer language plpgsql security definer set search_path to '' as $$
declare
  tg public.ve_targets;
  target numeric;
  label text;
  r record;
  below text := '';
  n integer := 0;
  k text := p_kind || ':' || p_from;
begin
  select * into tg from public.ve_targets where tenant_id = p_tenant and effective_from <= p_to order by effective_from desc limit 1;
  if tg.id is null then return 0; end if;
  target := case p_kind when 'weekly' then tg.weekly when 'mid_month' then tg.mid_month else tg.monthly end;
  label := case p_kind when 'weekly' then 'Weekly review' when 'mid_month' then 'Mid-month review' else 'Monthly review' end;
  for r in
    select e.member_id, coalesce(nullif(p.full_name, ''), 'Editor') nm,
           private.ve_expected(p_tenant, e.member_id, p_from, p_to, target) exp,
           private.ve_points_between(p_tenant, e.member_id, p_from, p_to) got
    from public.ve_editors e join public.tenant_members m on m.id = e.member_id left join public.profiles p on p.id = m.user_id
    where e.tenant_id = p_tenant and e.active and m.status = 'active'
    order by 2
  loop
    if r.exp > 0 and r.got < r.exp then
      insert into public.notifications (tenant_id, member_id, kind, title, body, link, dedupe_key)
      values (p_tenant, r.member_id, 've_' || p_kind, label || ': below target',
              format('%s · expected %s points · achieved %s · remaining %s (%s to %s)', r.nm, r.exp, r.got, r.exp - r.got,
                     to_char(p_from, 'DD Mon'), to_char(p_to, 'DD Mon')),
              '/video-editing', k)
      on conflict do nothing;
      below := below || format(E'\n%s: %s of %s (remaining %s)', r.nm, r.got, r.exp, r.exp - r.got);
      n := n + 1;
    end if;
  end loop;
  if n > 0 then
    insert into public.notifications (tenant_id, member_id, kind, title, body, link, dedupe_key)
    select p_tenant, m.id, 've_' || p_kind || '_team', format('%s: %s editor%s below target', label, n, case when n = 1 then '' else 's' end),
           format('%s to %s', to_char(p_from, 'DD Mon'), to_char(p_to, 'DD Mon')) || below, '/video-editing', k || ':team'
    from public.tenant_members m
    where m.tenant_id = p_tenant and m.status = 'active' and private.ve_is_lead(p_tenant, m.id)
    on conflict do nothing;
  end if;
  return n;
end $$;

-- every evening (19:00 India): Saturday → the week (Mon–Fri); the 16th → 1st to 15th; the month's last day → the month
create or replace function private.ve_reminders_tick()
returns void language plpgsql security definer set search_path to '' as $$
declare
  d date := (now() at time zone 'Asia/Kolkata')::date;
  t uuid;
begin
  for t in select s.tenant_id from public.ve_settings s join public.tenants x on x.id = s.tenant_id where s.team_id is not null loop
    if extract(isodow from d) = 6 then perform private.ve_review(t, 'weekly', d - 5, d - 1); end if;
    if extract(day from d) = 16 then perform private.ve_review(t, 'mid_month', date_trunc('month', d)::date, date_trunc('month', d)::date + 14); end if;
    if (d + 1) = date_trunc('month', d + 1)::date then perform private.ve_review(t, 'monthly', date_trunc('month', d)::date, d); end if;
  end loop;
end $$;

do $$ begin
  if exists (select 1 from cron.job where jobname = 've-reminders') then perform cron.unschedule('ve-reminders'); end if;
  perform cron.schedule('ve-reminders', '30 13 * * *', $c$select private.ve_reminders_tick()$c$);
end $$;

-- ---------- Amiett: the team, its editors, video types, point tables, targets ----------
do $$
declare
  t uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e';
  team uuid;
  s uuid; l uuid; a uuid;
begin
  if not exists (select 1 from public.tenants where id = t) then return; end if;
  select id into team from public.work_teams where tenant_id = t and name = 'Video Editing';
  insert into public.ve_settings (tenant_id, team_id) values (t, team) on conflict (tenant_id) do nothing;

  -- the editors: the Video Editing team's members (its leads who don't edit are left out; a lead can add them)
  insert into public.ve_editors (tenant_id, member_id)
  select t, m.id from public.tenant_members m left join public.profiles p on p.id = m.user_id
  where m.tenant_id = t and m.status = 'active'
    and p.full_name in ('Shivani', 'Aryan', 'Rajdeep', 'Savita', 'Abhishek Saini', 'Varsha', 'Abhishek Mali', 'Rajesh')
  on conflict do nothing;

  insert into public.ve_types (tenant_id, code, name, sort_order) values
    (t, 'short', 'Short-form (Reels / Shorts)', 1), (t, 'long', 'Long-form', 2), (t, 'ak_live', 'A.K. Live Cut', 3)
  on conflict (tenant_id, name) do nothing;
  select id into s from public.ve_types where tenant_id = t and code = 'short';
  select id into l from public.ve_types where tenant_id = t and code = 'long';
  select id into a from public.ve_types where tenant_id = t and code = 'ak_live';

  insert into public.ve_slabs (tenant_id, type_id, effective_from, up_to_sec, points) values
    (t, s, '2026-12-01', 74, 1), (t, s, '2026-12-01', 104, 1.5), (t, s, '2026-12-01', 134, 2), (t, s, '2026-12-01', 164, 2.5), (t, s, '2026-12-01', 180, 3),
    (t, l, '2026-12-01', 600, 5), (t, l, '2026-12-01', 1200, 10), (t, l, '2026-12-01', 1800, 15), (t, l, '2026-12-01', 2400, 20), (t, l, '2026-12-01', 3000, 25), (t, l, '2026-12-01', 3600, 30),
    (t, a, '2026-12-01', 1800, 1), (t, a, '2026-12-01', 3600, 2), (t, a, '2026-12-01', 5400, 3)
  on conflict do nothing;

  insert into public.ve_targets (tenant_id, effective_from, daily, weekly, mid_month, monthly)
  values (t, '2026-12-01', 4, 20, 50, 100) on conflict do nothing;
end $$;

-- reminders only for periods after the team started using it (the first video's date): no "below target" for
-- weeks / months before that
alter table public.ve_settings add column if not exists started_on date;

create or replace function private.ve_started()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  update public.ve_settings set started_on = coalesce(started_on, new.assigned_on) where tenant_id = new.tenant_id and started_on is null;
  return new;
end $$;
drop trigger if exists ve_videos_started on public.ve_videos;
create trigger ve_videos_started after insert on public.ve_videos for each row execute function private.ve_started();

create or replace function private.ve_reminders_tick()
returns void language plpgsql security definer set search_path to '' as $$
declare
  d date := (now() at time zone 'Asia/Kolkata')::date;
  t uuid;
  st date;
  m0 date := date_trunc('month', d)::date;
begin
  for t, st in select s.tenant_id, s.started_on from public.ve_settings s join public.tenants x on x.id = s.tenant_id where s.team_id is not null and s.started_on is not null loop
    if extract(isodow from d) = 6 and d - 5 >= st then perform private.ve_review(t, 'weekly', d - 5, d - 1); end if;
    if extract(day from d) = 16 and m0 >= st then perform private.ve_review(t, 'mid_month', m0, m0 + 14); end if;
    if (d + 1) = date_trunc('month', d + 1)::date and m0 >= st then perform private.ve_review(t, 'monthly', m0, d); end if;
  end loop;
end $$;

-- Amiett: Prince leads the Video Editing team too (he stays in Social Media)
insert into public.work_team_members (team_id, member_id, tenant_id, is_lead)
select wt.id, m.id, wt.tenant_id, true
from public.work_teams wt join public.tenant_members m on m.tenant_id = wt.tenant_id join public.profiles p on p.id = m.user_id
where wt.tenant_id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and wt.name = 'Video Editing' and p.full_name = 'Prince' and m.status = 'active'
on conflict do nothing;

update public.tenants set extra_pages = extra_pages || array(
  select x from unnest(array['/video-editing', '/video-editing/videos', '/video-editing/pending', '/video-editing/management', '/video-editing/settings']) x
  where not x = any(extra_pages))
where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
