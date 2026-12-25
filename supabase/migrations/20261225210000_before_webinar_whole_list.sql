-- Before a webinar starts: besides the people registered for a date, the reminders also go to EVERY person of the
-- webinar's own list (Participants: Pride Student / CSV list, saved in webinar_audience_people), whether or not Zoom
-- registered them (Zoom has a limit, the workflow has none). Their run is made for each date starting within the next
-- 8 days. People without a lead can't be in a workflow. Only adds runs; never deletes.
create or replace function private.start_webinar_workflows() returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)
  select w.tenant_id, w.id, r.lead_id, e.id
    from public.workflows w
    cross join lateral (
      select coalesce(nullif(n.value -> 'data' ->> 'amount', '')::numeric, 0)
             * case n.value -> 'data' ->> 'unit' when 'days' then 1440 when 'hours' then 60 else 1 end as mins,
             case when jsonb_typeof(n.value -> 'data' -> 'categories') = 'array' then n.value -> 'data' -> 'categories' else '[]'::jsonb end as cats
        from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1) t
    join public.events e on e.webinar_id = w.webinar_id and not e.is_cancelled
    join public.webinar_registrations r on r.event_id = e.id and r.moved_to_event is null
   where w.is_active and w.archived_at is null and w.webinar_id is not null
     and w.trigger_type in ('before_event', 'after_event')
     and case when w.trigger_type = 'before_event' then
            ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
          else
            ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') + make_interval(mins => t.mins::int) <= now()
            and ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') + make_interval(mins => t.mins::int) > now() - interval '1 day'
            and (jsonb_array_length(t.cats) = 0 or (r.categorized_at is not null and t.cats ? coalesce(r.category, '')))
          end
  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test do nothing;

  -- Before a webinar: the whole saved list of the webinar (List of people), for its dates in the next 8 days
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)
  select distinct w.tenant_id, w.id, p.lead_id, e.id
    from public.workflows w
    join public.webinars wb on wb.id = w.webinar_id and wb.audience = 'csv'
    join public.events e on e.webinar_id = w.webinar_id and not e.is_cancelled
    join public.webinar_audience_people p on p.webinar_id = w.webinar_id and p.lead_id is not null
                                         and (p.event_id is null or p.event_id = e.id)
   where w.is_active and w.archived_at is null and w.trigger_type = 'before_event'
     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
     and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') <= now() + interval '8 days'
  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test do nothing;
end $$;

-- Workflow builder info: per coming date, everyone the reminders go to (registered + the saved list, once each)
create or replace function public.webinar_trigger_info(p_webinar uuid)
returns jsonb
language sql stable security definer set search_path to ''
as $$
  select jsonb_build_object(
    'audience', w.audience,
    'courses', coalesce(array_length(w.audience_courses, 1), 0),
    'list', (select jsonb_build_object('people', count(*), 'leads', count(p.lead_id), 'with_email', count(*) filter (where coalesce(p.email, '') <> ''))
               from public.webinar_audience_people p where p.webinar_id = w.id),
    'dates', coalesce((
      select jsonb_agg(jsonb_build_object('date', e.event_date, 'start', e.start_time, 'registered', r.n, 'with_phone', r.ph,
                                          'total', a.n, 'total_phone', a.ph) order by e.event_date)
        from (select e.* from public.events e
               where e.webinar_id = w.id and not coalesce(e.is_cancelled, false)
                 and e.event_date >= (now() at time zone 'Asia/Kolkata')::date
               order by e.event_date limit 3) e
        cross join lateral (
          select count(*) n, count(*) filter (where coalesce(l.phone, l.whatsapp, '') <> '') ph
            from public.webinar_registrations g left join public.leads l on l.id = g.lead_id
           where g.event_id = e.id and g.moved_to_event is null) r
        cross join lateral (
          select count(*) n, count(*) filter (where coalesce(l.phone, l.whatsapp, '') <> '') ph
            from (select g.lead_id from public.webinar_registrations g where g.event_id = e.id and g.moved_to_event is null and g.lead_id is not null
                  union
                  select p.lead_id from public.webinar_audience_people p
                   where w.audience = 'csv' and p.webinar_id = w.id and p.lead_id is not null and (p.event_id is null or p.event_id = e.id)) x
            join public.leads l on l.id = x.lead_id) a
    ), '[]'::jsonb))
  from public.webinars w
  where w.id = p_webinar and (private.is_member(w.tenant_id) or private.is_platform_owner())
$$;
