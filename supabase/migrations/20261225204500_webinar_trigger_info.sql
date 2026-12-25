-- Workflow builder → Before / After webinar trigger: who the webinar's people are (its Participants setting and how many
-- are saved) and, for its next dates, how many are registered (and have a phone for WhatsApp). Read only.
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
      select jsonb_agg(jsonb_build_object('date', e.event_date, 'start', e.start_time, 'registered', r.n, 'with_phone', r.ph) order by e.event_date)
        from (select e.* from public.events e
               where e.webinar_id = w.id and not coalesce(e.is_cancelled, false)
                 and e.event_date >= (now() at time zone 'Asia/Kolkata')::date
               order by e.event_date limit 3) e
        cross join lateral (
          select count(*) n, count(*) filter (where coalesce(l.phone, l.whatsapp, '') <> '') ph
            from public.webinar_registrations g left join public.leads l on l.id = g.lead_id
           where g.event_id = e.id and g.moved_to_event is null) r
    ), '[]'::jsonb))
  from public.webinars w
  where w.id = p_webinar and (private.is_member(w.tenant_id) or private.is_platform_owner())
$$;
revoke all on function public.webinar_trigger_info(uuid) from public, anon;
grant execute on function public.webinar_trigger_info(uuid) to authenticated;
