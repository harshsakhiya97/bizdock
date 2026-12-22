-- "Need registration?" on a webinar (default yes, as before). No: its Zoom meeting has no registration (people join with
-- the plain link), nobody is registered by BizDock (uploaded list, course students, workflows, copies to later dates),
-- and nothing comes back from Zoom into leads or attendance (no registrant pulls, no attendance / Q&A pulls).
-- Also: Pride and Parikshit Sir get Amiett's 'zoom-reg-leads' (who registers on a date's Zoom form, with the webinar's
-- registration questions, becomes a lead and a registration of that date).

alter table public.webinars add column if not exists needs_registration boolean not null default true;

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'zoom-reg-leads')
 where id in ('cfdf9009-0f78-4041-83c1-1975ce98e234', (select id from public.tenants where name = 'Parikshit sir' limit 1))
   and not ('zoom-reg-leads' = any (coalesce(extra_pages, '{}')));

-- the date a new registration goes to: none when the webinar has no registration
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
  if w.id is null then return up; end if;
  if not w.needs_registration then return null; end if;
  if w.reg_mode <> 'day1' then return up; end if;
  select * into d1 from public.events e
   where e.webinar_id = w.id and not e.is_cancelled
   order by e.event_date, e.start_time limit 1;
  if d1.id is null then return null; end if;
  if ((d1.event_date + d1.start_time) at time zone 'Asia/Kolkata') - make_interval(mins => coalesce(w.reg_close_minutes, 15)) > now() then
    return d1.id;
  end if;
  return null;
end $$;

-- Zoom-form registrations: only webinars with registration
create or replace function public.event_regs_due(p_limit integer default 20)
returns table(id uuid, tenant_id uuid, zoom_account_id uuid, zoom_id text, zoom_kind text, questions jsonb, q_hash text, need_q boolean, audience text)
language sql
stable
security definer
set search_path to ''
as $function$
  select e.id, e.tenant_id, e.zoom_account_id, e.zoom_webinar_id, coalesce(e.zoom_kind, 'meeting'), w.reg_questions,
         md5(w.reg_questions::text || coalesce(w.audience, '')),
         p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at is null or p.q_at < e.updated_at,
         coalesce(w.audience, 'anyone')
    from public.events e
    join public.webinars w on w.id = e.webinar_id and w.archived_at is null and w.needs_registration
    join public.tenants t on t.id = e.tenant_id and 'zoom-reg-leads' = any(coalesce(t.extra_pages, '{}'))
    left join private.event_reg_pulls p on p.event_id = e.id
   where not e.is_cancelled and e.zoom_webinar_id is not null and e.zoom_account_id is not null
     and e.event_date between current_date - 1 and current_date + 60
     and (p.pulled_at is null or p.pulled_at < now() - interval '5 minutes'
          or p.q_hash is distinct from md5(w.reg_questions::text || coalesce(w.audience, '')) or p.q_at < e.updated_at)
   order by p.pulled_at nulls first, e.event_date
   limit p_limit
$function$;

-- attendance / Q&A / chat pulls: not for a webinar without registration
create or replace function public.zoom_due(p_limit integer default 10)
returns table(kind text, id uuid)
language sql
stable
security definer
set search_path to ''
as $function$
  (select 'meeting', m.id from public.meetings m
   where (m.zoom_meeting_id is not null
          or (m.zoom_import and exists (select 1 from public.meeting_recordings r where r.meeting_id = m.id and r.source = 'zoom' and r.zoom_uuid is not null)))
     and m.zoom_account_id is not null and m.status <> 'cancelled'
     and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') > now() - interval '3 days'
     and ((m.zoom_pull_count = 0 and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') < now() - interval '5 minutes')
       or (m.zoom_pull_count = 1 and ((m.meeting_date + m.end_time) at time zone 'Asia/Kolkata') < now() - interval '4 hours'))
   limit p_limit)
  union all
  (select 'event', e.id from public.events e
   where e.zoom_webinar_id is not null and e.zoom_account_id is not null and not e.is_cancelled
     and not exists (select 1 from public.webinars w where w.id = e.webinar_id and not w.needs_registration)
     and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') > now() - interval '3 days'
     and ((e.zoom_pull_count = 0 and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') < now() - interval '5 minutes')
       or (e.zoom_pull_count = 1 and ((coalesce(e.end_date, e.event_date) + coalesce(e.end_time, e.start_time, time '23:00')) at time zone 'Asia/Kolkata') < now() - interval '4 hours'))
   limit p_limit)
$function$;

-- a recurring webinar's Zoom meeting follows a change of "Need registration?" (only a "no" is added to the rule, so the
-- rules of the webinars made so far stay the same)
create or replace function private.webinar_series_rule(w public.webinars)
returns text
language sql
immutable
set search_path to ''
as $function$
  select concat_ws('|', w.title, array_to_string(w.weekdays, ','), w.first_date, w.stop_date, w.start_time, w.end_time, w.zoom_account_id,
                   case when not w.needs_registration then 'no-registration' end)
$function$;

-- a webinar whose dates are separate Zoom meetings: its coming dates' meetings are made again with / without registration
create or replace function private.webinar_registration_changed()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  e record;
begin
  if new.needs_registration is not distinct from old.needs_registration or new.archived_at is not null then return new; end if;
  if private.webinar_series_mode(new.id) then return new; end if;
  for e in select id from public.events
            where webinar_id = new.id and not is_cancelled and zoom_webinar_id is not null and zoom_account_id is not null
              and ((event_date + start_time) at time zone 'Asia/Kolkata') > now()
  loop
    perform private.kick_zoom(jsonb_build_object('action', 'sync', 'kind', 'event', 'id', e.id));
  end loop;
  return new;
end $$;

drop trigger if exists webinars_registration_changed on public.webinars;
create trigger webinars_registration_changed
  after update of needs_registration on public.webinars
  for each row execute function private.webinar_registration_changed();
