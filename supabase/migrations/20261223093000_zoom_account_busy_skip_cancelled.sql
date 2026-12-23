-- "This Zoom account already has … at this time": a deleted webinar's dates (cancelled, the webinar archived) no longer count
create or replace function public.zoom_account_busy(p_tenant uuid, p_account uuid, p_date date, p_start time without time zone, p_end time without time zone, p_exclude uuid default null::uuid)
returns table(kind text, title text, start_time time without time zone, end_time time without time zone)
language sql stable security definer set search_path to '' as $function$
  select * from (
    select 'meeting'::text, coalesce(nullif(trim(m.title), ''), 'Meeting'), m.start_time, m.end_time
      from public.meetings m
     where m.tenant_id = p_tenant and m.zoom_account_id = p_account and m.mode = 'online'
       and m.status <> 'cancelled' and m.meeting_date = p_date
       and m.start_time < p_end and coalesce(m.end_time, m.start_time + interval '1 hour') > p_start
       and (p_exclude is null or m.id <> p_exclude)
    union all
    select 'webinar'::text, coalesce(nullif(trim(e.title), ''), 'Webinar'), e.start_time, e.end_time
      from public.events e
     where e.tenant_id = p_tenant and e.zoom_account_id = p_account and e.event_date = p_date
       and not e.is_cancelled
       and not exists (select 1 from public.webinars w where w.id = e.webinar_id and w.archived_at is not null)
       and e.start_time < p_end and coalesce(e.end_time, e.start_time + interval '1 hour') > p_start
  ) x
  where private.is_member(p_tenant)
  order by 3
$function$;
