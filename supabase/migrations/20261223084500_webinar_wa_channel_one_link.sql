-- A WhatsApp channel is always one link for the whole webinar (wa_link); a WhatsApp group is one link per date, or one
-- link when the same people are on every date (Day 1's people only / + new registrations).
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
  -- one link for the webinar: a channel, or a group whose people are the same on every date
  if (w.wa_kind = 'channel' or w.reg_mode in ('day1', 'carry')) and coalesce(btrim(w.wa_link), '') <> '' then
    return btrim(w.wa_link);
  end if;
  if w.wa_kind = 'channel' then return null; end if;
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
