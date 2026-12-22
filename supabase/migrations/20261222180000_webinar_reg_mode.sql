-- "Who joins each date?" (webinars.reg_mode), in place of the Yes / No of day1_only (kept, set in step):
--   each  = only new registrations: every date has its own registrations (as before)
--   day1  = Day 1's people only: people register only for Day 1, then everyone on Day 1 is put on every later date;
--           registration closes once Day 1's registration closes
--   carry = Day 1's people + new registrations: whoever registers is put on their date and every later date;
--           registration stays open (newcomers register for the coming date)

alter table public.webinars add column if not exists reg_mode text not null default 'each';
do $$ begin
  alter table public.webinars add constraint webinars_reg_mode_check check (reg_mode in ('each', 'day1', 'carry'));
exception when duplicate_object then null; end $$;
update public.webinars set reg_mode = 'day1' where day1_only and reg_mode = 'each';

-- the date a new registration goes to: the coming date; "Day 1's people only": Day 1 until its registration closes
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
  if w.id is null or w.reg_mode <> 'day1' then return up; end if;
  select * into d1 from public.events e
   where e.webinar_id = w.id and not e.is_cancelled
   order by e.event_date, e.start_time limit 1;
  if d1.id is null then return null; end if;
  if ((d1.event_date + d1.start_time) at time zone 'Asia/Kolkata') - make_interval(mins => coalesce(w.reg_close_minutes, 15)) > now() then
    return d1.id;
  end if;
  return null;
end $$;

-- registrations to put on the later dates: "Day 1's people only" from Day 1's registrations, "Day 1's people + new
-- registrations" from each person's first registration; the later (coming) dates they're not on yet
create or replace function public.webinar_day1_due(p_limit int default 50)
returns table (reg_id uuid, tenant_id uuid, webinar_id uuid, lead_id uuid, event_ids uuid[])
language sql
stable
security definer
set search_path to ''
as $$
  with d1 as (
    select distinct on (e.webinar_id) e.webinar_id, e.id
      from public.events e
      join public.webinars w on w.id = e.webinar_id
     where w.reg_mode = 'day1' and w.archived_at is null and not e.is_cancelled
     order by e.webinar_id, e.event_date, e.start_time
  ),
  base as (
    select distinct on (r.webinar_id, r.lead_id) r.id, r.tenant_id, r.webinar_id, r.lead_id, r.copy_tried_at,
           e.event_date, e.start_time
      from public.webinar_registrations r
      join public.webinars w on w.id = r.webinar_id and w.archived_at is null and w.reg_mode in ('day1', 'carry')
      join public.events e on e.id = r.event_id and not e.is_cancelled
     where r.join_url is not null and r.moved_to_event is null
       and (w.reg_mode = 'carry' or r.event_id in (select d1.id from d1))
     order by r.webinar_id, r.lead_id, e.event_date, e.start_time
  )
  select b.id, b.tenant_id, b.webinar_id, b.lead_id, array_agg(l.id order by l.event_date, l.start_time)
    from base b
    join public.events l on l.webinar_id = b.webinar_id and not l.is_cancelled and l.zoom_webinar_id is not null
                        and (l.event_date, l.start_time) > (b.event_date, b.start_time)
                        and ((l.event_date + l.start_time) at time zone 'Asia/Kolkata') > now()
   where (b.copy_tried_at is null or b.copy_tried_at < now() - interval '20 hours')
     and not exists (select 1 from public.webinar_registrations x where x.event_id = l.id and x.lead_id = b.lead_id)
   group by b.id, b.tenant_id, b.webinar_id, b.lead_id
   limit p_limit
$$;

-- the date widget: "Day 1's people only" shows only Day 1 (nothing once its registration closes)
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
    and (w.reg_mode <> 'day1' or not exists (select 1 from public.events e2 where e2.webinar_id = w.id and not e2.is_cancelled
                                               and (e2.event_date, e2.start_time) < (e.event_date, e.start_time)))
  order by e.event_date, e.start_time
  limit 1
$function$;

-- the WhatsApp group link: "Day 1's people only" keeps Day 1's group (the same people are on every date)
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
  if w.reg_mode = 'day1' then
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
