-- Leads → Webinars board: a lead moves from one webinar session to another (or from no session to one).
-- The old session: the registration is marked moved (kept), its queued reminders stop, the Zoom registrant is cancelled.
-- The new one: the webinar's registration workflow runs for this session (Zoom registration, own link + short link, WhatsApp).

-- the board: the sessions in the window and their (not moved) registrants; busy = leads on a session from p_from on
create or replace function public.webinar_board(p_tenant uuid, p_business uuid, p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path to ''
as $$
declare res jsonb;
begin
  if not (private.has_permission(p_tenant, 'leads', 'view') or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as (
    select e.id, e.webinar_id, w.title, e.event_date, e.start_time, e.end_time,
           ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') <= now() as started,
           e.zoom_webinar_id is not null as has_zoom,
           exists (select 1 from public.workflows x where x.webinar_id = w.id and x.archived_at is null and x.is_active
                     and exists (select 1 from jsonb_array_elements(x.nodes) t(n) where n ->> 'type' = 'register_webinar')) as reg_on
      from public.events e join public.webinars w on w.id = e.webinar_id
     where e.tenant_id = p_tenant and not e.is_cancelled and w.archived_at is null
       and (p_business is null or w.business_id = p_business)
       and e.event_date between p_from and p_to)
  select jsonb_build_object(
    'sessions', coalesce((select jsonb_agg(to_jsonb(s) order by s.event_date, s.start_time, s.title) from s), '[]'::jsonb),
    'regs', coalesce((select jsonb_agg(jsonb_build_object('lead_id', r.lead_id, 'event_id', r.event_id, 'category', r.category,
                                                          'category_name', r.category_name, 'minutes', r.attended_minutes))
                        from public.webinar_registrations r where r.event_id in (select id from s) and r.moved_to_event is null), '[]'::jsonb),
    'busy', coalesce((select jsonb_agg(distinct r.lead_id)
                        from public.webinar_registrations r join public.events e on e.id = r.event_id
                        join public.webinars w on w.id = e.webinar_id
                       where r.tenant_id = p_tenant and r.moved_to_event is null and not e.is_cancelled and e.event_date >= p_from
                         and (p_business is null or w.business_id = p_business)), '[]'::jsonb)) into res;
  return res;
end $$;
grant execute on function public.webinar_board(uuid, uuid, date, date) to authenticated;

create or replace function public.webinar_move_lead(p_lead uuid, p_event uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  ev public.events;
  w public.webinars;
  wf uuid;
  o record;
  moved int := 0;
  froms text := '';
begin
  select * into ev from public.events where id = p_event and webinar_id is not null and not is_cancelled;
  if ev.id is null then raise exception 'The webinar session was not found.'; end if;
  select * into w from public.webinars where id = ev.webinar_id;
  if not private.has_permission(ev.tenant_id, 'leads', 'edit') then raise exception 'You are not allowed to change leads.'; end if;
  if not exists (select 1 from public.leads where id = p_lead and tenant_id = ev.tenant_id) then raise exception 'The lead was not found.'; end if;
  if ((ev.event_date + ev.start_time) at time zone 'Asia/Kolkata') <= now() then
    raise exception 'This session has already started: leads can only move to a coming session.';
  end if;
  if exists (select 1 from public.webinar_registrations where event_id = ev.id and lead_id = p_lead and moved_to_event is null) then
    raise exception 'The lead is already registered for this session.';
  end if;
  select x.id into wf from public.workflows x
   where x.webinar_id = w.id and x.archived_at is null and x.is_active
     and exists (select 1 from jsonb_array_elements(x.nodes) t(n) where n ->> 'type' = 'register_webinar')
   order by x.created_at desc limit 1;
  if wf is null then
    raise exception 'Switch on the registration workflow of “%” first: it registers the lead on Zoom and sends the joining link.', w.title;
  end if;

  -- off their other coming sessions (past ones stay: they're their history)
  for o in
    select r.id, r.event_id, r.registrant_id, e.zoom_webinar_id, e.event_date, e.title
      from public.webinar_registrations r join public.events e on e.id = r.event_id
     where r.lead_id = p_lead and r.event_id <> ev.id and r.moved_to_event is null and not e.is_cancelled
       and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
  loop
    update public.webinar_registrations set moved_to_event = ev.id, moved_to_date = ev.event_date where id = o.id;
    update public.workflow_runs set status = 'stopped', error = 'The lead moved to another webinar session.', updated_at = now()
     where lead_id = p_lead and status in ('queued', 'waiting') and (event_id = o.event_id or state ->> 'event_id' = o.event_id::text);
    if coalesce(o.registrant_id, '') <> '' and o.zoom_webinar_id is not null then
      perform net.http_post(
        url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom',
        headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
        body := jsonb_build_object('action', 'unregister', 'event_id', o.event_id, 'registrant_id', o.registrant_id),
        timeout_milliseconds := 30000);
    end if;
    froms := froms || case when froms = '' then '' else ', ' end || format('“%s” on %s', o.title, to_char(o.event_date, 'DD Mon YYYY'));
    moved := moved + 1;
  end loop;

  -- back to a session they were moved off: registered afresh
  update public.webinar_registrations set moved_to_event = null, moved_to_date = null, join_url = null, short_link = null, registrant_id = null
   where event_id = ev.id and lead_id = p_lead and moved_to_event is not null;

  insert into public.lead_activities (tenant_id, lead_id, kind, note)
  values (ev.tenant_id, p_lead, 'note',
          case when moved > 0 then format('Moved from the webinar %s to “%s” on %s', froms, ev.title, to_char(ev.event_date, 'DD Mon YYYY'))
               else format('Put on the webinar “%s” on %s', ev.title, to_char(ev.event_date, 'DD Mon YYYY')) end);

  -- the registration workflow for this session
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, event_id)
  values (ev.tenant_id, wf, p_lead, ev.id)
  on conflict (workflow_id, lead_id, event_id) where event_id is not null and not is_test
  do update set status = 'queued', node_id = 'trigger', next_at = now(), log = '[]'::jsonb, error = null, state = '{}'::jsonb, updated_at = now();
  begin perform private.kick_workflow_runner(); exception when others then null; end;
  return jsonb_build_object('moved_from', moved, 'event_id', ev.id, 'date', ev.event_date);
end $$;
grant execute on function public.webinar_move_lead(uuid, uuid) to authenticated;

-- a lead moved to another session: no reminders / after-webinar runs for the old one
CREATE OR REPLACE FUNCTION private.start_webinar_workflows()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.webinar_reg_breakdown(p_webinar uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare w public.webinars; res jsonb;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or not (private.is_member(w.tenant_id) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with d as (
    select e.id, e.event_date, e.start_time, e.end_time,
           ((e.event_date + coalesce(e.end_time, e.start_time)) at time zone 'Asia/Kolkata') <= now() ended
      from public.events e where e.webinar_id = p_webinar and not e.is_cancelled
     order by e.event_date desc, e.start_time desc limit 6),
  r as (select r.event_id, r.category, coalesce(r.attended_minutes, 0) mins, r.categorized_at from public.webinar_registrations r
         where r.event_id in (select id from d) and r.moved_to_event is null),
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
end $function$;
