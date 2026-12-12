-- After a webinar ends: optional filter on the trigger (nodes → trigger → data.categories = registration category keys).
-- Empty / missing = everyone registered (as before). With a filter, a lead starts once its registration is categorized
-- (by minutes attended) into one of those categories.
create or replace function private.start_webinar_workflows()
returns void language plpgsql security definer set search_path to '' as $$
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
    join public.webinar_registrations r on r.event_id = e.id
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
end $$;

-- the trigger box: registered / attended / not attended and each category, for the webinar's last 6 dates
create or replace function public.webinar_reg_breakdown(p_webinar uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare w public.webinars; res jsonb;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or not (private.is_member(w.tenant_id) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with d as (
    select e.id, e.event_date, e.start_time, e.end_time,
           ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') <= now() ended
      from public.events e where e.webinar_id = p_webinar and not e.is_cancelled
     order by e.event_date desc, e.start_time desc limit 6),
  r as (select r.event_id, r.category, coalesce(r.attended_minutes, 0) mins, r.categorized_at from public.webinar_registrations r where r.event_id in (select id from d)),
  per as (
    select d.id, d.event_date, d.ended,
           count(r.event_id) registered,
           count(r.event_id) filter (where r.mins > 0) attended,
           count(r.event_id) filter (where d.ended and r.mins <= 0) not_attended,
           count(r.event_id) filter (where r.categorized_at is not null) categorized,
           coalesce((select jsonb_object_agg(k, n) from (select r2.category k, count(*) n from r r2 where r2.event_id = d.id and r2.category is not null group by r2.category) x), '{}') by_cat
      from d left join r on r.event_id = d.id
     group by d.id, d.event_date, d.ended)
  select jsonb_build_object(
    'categories', w.categories,
    'dates', coalesce((select jsonb_agg(to_jsonb(per) order by per.event_date desc) from per), '[]'::jsonb)) into res;
  return res;
end $$;
grant execute on function public.webinar_reg_breakdown(uuid) to authenticated;
