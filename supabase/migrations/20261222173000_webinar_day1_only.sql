-- "Registration stops after Day 1" (webinars.day1_only): people register only for Day 1, until its registration closes;
-- everyone registered for Day 1 is then registered for every later date of the webinar too (the zoom function's
-- day1_copy, every minute). Off (the default): each date has its own registrations, as before.

alter table public.webinars add column if not exists day1_only boolean not null default false;

-- on a Day 1 registration: when its copy to the later dates was last tried, and why it failed
alter table public.webinar_registrations add column if not exists copy_tried_at timestamptz;
alter table public.webinar_registrations add column if not exists copy_error text;

-- the date a new registration goes to: the coming date; for a Day-1-only webinar, Day 1 until its registration closes
-- (then none: registration is closed)
create or replace function public.webinar_reg_event(p_webinar uuid)
returns uuid
language plpgsql
security definer
set search_path to ''
as $$
declare
  w public.webinars;
  up uuid;
  d1 public.events;
begin
  up := public.webinar_upcoming(p_webinar);
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or not coalesce(w.day1_only, false) then return up; end if;
  select * into d1 from public.events e
   where e.webinar_id = w.id and not e.is_cancelled
   order by e.event_date, e.start_time limit 1;
  if d1.id is null then return null; end if;
  if ((d1.event_date + d1.start_time) at time zone 'Asia/Kolkata') - make_interval(mins => coalesce(w.reg_close_minutes, 15)) > now() then
    return d1.id;
  end if;
  return null;
end $$;
revoke all on function public.webinar_reg_event(uuid) from public, anon, authenticated;
grant execute on function public.webinar_reg_event(uuid) to service_role;

-- Day 1 registrations of Day-1-only webinars not yet on every later (coming) date
create or replace function public.webinar_day1_due(p_limit int default 50)
returns table (reg_id uuid, tenant_id uuid, webinar_id uuid, lead_id uuid, event_ids uuid[])
language sql
stable
security definer
set search_path to ''
as $$
  with d1 as (
    select distinct on (e.webinar_id) e.webinar_id, e.id, e.event_date, e.start_time
      from public.events e
      join public.webinars w on w.id = e.webinar_id
     where w.day1_only and w.archived_at is null and not e.is_cancelled
     order by e.webinar_id, e.event_date, e.start_time
  )
  select r.id, r.tenant_id, r.webinar_id, r.lead_id, array_agg(l.id order by l.event_date, l.start_time)
    from d1
    join public.webinar_registrations r on r.event_id = d1.id and r.join_url is not null and r.moved_to_event is null
    join public.events l on l.webinar_id = d1.webinar_id and not l.is_cancelled and l.id <> d1.id
                        and l.zoom_webinar_id is not null
                        and (l.event_date, l.start_time) > (d1.event_date, d1.start_time)
                        and ((l.event_date + l.start_time) at time zone 'Asia/Kolkata') > now()
   where (r.copy_tried_at is null or r.copy_tried_at < now() - interval '20 hours')
     and not exists (select 1 from public.webinar_registrations x where x.event_id = l.id and x.lead_id = r.lead_id)
   group by r.id, r.tenant_id, r.webinar_id, r.lead_id
   limit p_limit
$$;
revoke all on function public.webinar_day1_due(int) from public, anon, authenticated;
grant execute on function public.webinar_day1_due(int) to service_role;

-- the uploaded list / course students: registered for the date a new registration goes to (Day 1 only, when set)
do $$
declare
  f text;
  def text;
begin
  foreach f in array array['private.webinar_csv_tick()', 'private.webinar_audience_tick()'] loop
    def := pg_get_functiondef(f::regprocedure);
    if position('public.webinar_upcoming(w.id)' in def) = 0 then
      if position('public.webinar_reg_event(w.id)' in def) > 0 then continue; end if;
      raise exception '% does not call webinar_upcoming(w.id)', f;
    end if;
    execute replace(def, 'public.webinar_upcoming(w.id)', 'public.webinar_reg_event(w.id)');
  end loop;
end $$;

-- the date widget: for a Day-1-only webinar only Day 1 (nothing once its registration closes)
create or replace function public.webinar_widget(p_code text)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
           'title', e.title,
           'date', e.event_date,
           'time', to_char(e.start_time, 'HH24:MI'),
           'end_time', to_char(coalesce(e.end_time, e.start_time), 'HH24:MI'),
           'start', to_char(((e.event_date + e.start_time) at time zone 'Asia/Kolkata') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'end', to_char(((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
           'switch', to_char((((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - make_interval(mins => coalesce(w.reg_close_minutes, 15))) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
  from public.widgets wd
  join public.webinars w on w.id = nullif(wd.config ->> 'webinar_id', '')::uuid and w.archived_at is null
  join public.events e on e.webinar_id = w.id and not e.is_cancelled
  where wd.code = p_code and wd.kind = 'webinar_date' and wd.is_active and wd.archived_at is null
    and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - make_interval(mins => coalesce(w.reg_close_minutes, 15)) > now()
    and (not w.day1_only or not exists (select 1 from public.events e2 where e2.webinar_id = w.id and not e2.is_cancelled
                                          and (e2.event_date, e2.start_time) < (e.event_date, e.start_time)))
  order by e.event_date, e.start_time
  limit 1
$function$;

-- the WhatsApp group link: for a Day-1-only webinar, Day 1's group until Day 1 is over (no group for the later dates:
-- the same people are in Day 1's)
create or replace function public.webinar_link_open(p_tenant uuid, p_slug text)
returns text
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  w public.webinars;
  v text;
  d date;
  cut interval;
begin
  select * into w from public.webinars
   where tenant_id = p_tenant and archived_at is null and (slug = lower(p_slug) or wa_slug = lower(p_slug)) limit 1;
  if w.id is null then return null; end if;
  if w.slug = lower(p_slug) then
    select e.meeting_link into v from public.events e
     where e.webinar_id = w.id and not e.is_cancelled
       and ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') > now()
     order by e.event_date, e.start_time limit 1;
    return v;
  end if;
  if w.day1_only then
    select e.event_date into d from public.events e
     where e.webinar_id = w.id and not e.is_cancelled
     order by e.event_date, e.start_time limit 1;
    if d is null then return null; end if;
    select g.invite_link into v from public.webinar_groups g where g.webinar_id = w.id and g.group_date = d;
    return v;
  end if;
  cut := make_interval(mins => coalesce(w.reg_close_minutes, 15));
  select e.event_date into d from public.events e
   where e.webinar_id = w.id and not e.is_cancelled and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut > now()
   order by e.event_date, e.start_time limit 1;
  if d is null then
    select g.invite_link into v from public.webinar_groups g
     where g.webinar_id = w.id and g.group_date >= (now() at time zone 'Asia/Kolkata')::date
       and g.group_date > coalesce((select max(e.event_date) from public.events e where e.webinar_id = w.id and not e.is_cancelled
                                     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut <= now()), '-infinity'::date)
     order by g.group_date limit 1;
    return v;
  end if;
  select g.invite_link into v from public.webinar_groups g where g.webinar_id = w.id and g.group_date = d;
  return v;
end $function$;

-- every minute: Day 1 registrants onto the later dates
select cron.schedule(
  'webinar-day1-copy',
  '* * * * *',
  $$select private.kick_zoom('{"action":"day1_copy"}'::jsonb) where exists (select 1 from public.webinar_day1_due(1))$$
);
