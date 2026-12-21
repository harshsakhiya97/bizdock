-- A weekly webinar as ONE Zoom recurring meeting (workspaces with the 'webinar-recurring' flag; others unchanged).
-- BizDock keeps one event per date (registrations, attendance, the board and the calendar stay per date); every date is
-- made up front, and each is an occurrence of the webinar's recurring Zoom meeting (events.zoom_occurrence_id). The
-- Zoom function's 'webinar_series' action keeps Zoom in step: it makes / changes the recurring meeting, moves an
-- occurrence whose date was rescheduled, and removes the occurrences of dates that were deleted.

alter table public.webinars add column if not exists zoom_series_id text;
alter table public.webinars add column if not exists zoom_series_rule text;
alter table public.webinars add column if not exists zoom_series_error text;
alter table public.webinars add column if not exists zoom_series_tried_at timestamptz;
alter table public.events add column if not exists zoom_occurrence_id text;
alter table public.events add column if not exists zoom_sync_key text;

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'webinar-recurring')
 where id = '6d760abd-7ccd-49f3-8a02-1ee712d7983b' and not ('webinar-recurring' = any (coalesce(extra_pages, '{}')));

-- a weekly webinar of a workspace with the flag: one recurring Zoom meeting
create or replace function private.webinar_series_mode(p_webinar uuid)
returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.webinars w join public.tenants t on t.id = w.tenant_id
                  where w.id = p_webinar and w.repeat = 'weekly' and 'webinar-recurring' = any (coalesce(t.extra_pages, '{}')))
$$;

-- what the recurring meeting is made from (Zoom is changed when it differs from what was last synced)
create or replace function private.webinar_series_rule(w public.webinars)
returns text language sql immutable set search_path to ''
as $$
  select concat_ws('|', w.title, array_to_string(w.weekdays, ','), w.first_date, w.stop_date, w.start_time, w.end_time, w.zoom_account_id)
$$;

-- every coming date of the webinar as an event (at most 50); coming events no longer in its schedule are called off
create or replace function private.webinar_make_dates(p_webinar uuid)
returns int language plpgsql security definer set search_path to ''
as $$
declare
  w public.webinars;
  s record;
  e public.events;
  tid uuid;
  cur date := null;
  keep date[] := '{}';
  changed int := 0;
  n int;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or w.archived_at is not null then return 0; end if;
  select id into tid from public.event_types where tenant_id = w.tenant_id and kind = 'webinar' order by is_active desc, sort_order limit 1;
  if tid is null then
    insert into public.event_types (tenant_id, name, kind, color, sort_order) values (w.tenant_id, 'Webinar', 'webinar', '#8b5cf6', 1)
    returning id into tid;
  end if;
  for i in 1..50 loop
    select * into s from private.webinar_next_slot(w, cur);
    exit when s.d is null;
    keep := keep || s.d;
    select * into e from public.events x where x.webinar_id = w.id and not x.is_cancelled and x.event_date = s.d order by x.start_time limit 1;
    if e.id is null then
      insert into public.events (tenant_id, business_id, type_id, title, event_date, start_time, end_time, description,
                                 zoom_account_id, zoom_kind, webinar_id, series_id, created_by)
      values (w.tenant_id, w.business_id, tid, w.title, s.d, s.st, s.et, w.description, w.zoom_account_id, 'meeting', w.id, w.id, w.created_by);
      changed := changed + 1;
    else
      update public.events
         set start_time = s.st, end_time = s.et, title = w.title, description = w.description,
             zoom_account_id = w.zoom_account_id, zoom_kind = 'meeting', business_id = w.business_id
       where id = e.id
         and (start_time, end_time, title, coalesce(description, ''), zoom_account_id, business_id)
             is distinct from (s.st, s.et, w.title, coalesce(w.description, ''), w.zoom_account_id, w.business_id);
      get diagnostics n = row_count;
      changed := changed + n;
    end if;
    cur := s.d;
  end loop;
  update public.events set is_cancelled = true
   where webinar_id = w.id and not is_cancelled and ((event_date + start_time) at time zone 'Asia/Kolkata') > now()
     and not (event_date = any (keep));
  get diagnostics n = row_count;
  return changed + n;
end $$;

-- Zoom needs a sync: no recurring meeting yet, the schedule changed, a date moved, or a called-off date still has its occurrence
create or replace function private.webinar_series_kick(p_webinar uuid, p_changed int default 0)
returns void language plpgsql security definer set search_path to ''
as $$
declare w public.webinars; v_rule text; v_due boolean; v_gap interval;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or w.archived_at is not null or w.zoom_account_id is null then return; end if;
  v_rule := private.webinar_series_rule(w);
  v_due := p_changed > 0
      or w.zoom_series_id is null
      or coalesce(w.zoom_series_rule, '') <> v_rule
      or exists (select 1 from public.events e where e.webinar_id = w.id and not e.is_cancelled
                   and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now()
                   and e.zoom_sync_key is distinct from concat_ws('|', e.event_date, e.start_time, e.end_time))
      or exists (select 1 from public.events e where e.webinar_id = w.id and e.is_cancelled
                   and (e.zoom_occurrence_id is not null or (e.zoom_webinar_id is not null and e.zoom_webinar_id is distinct from w.zoom_series_id))
                   and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') > now());
  if not v_due then return; end if;
  -- not again while one runs (a minute), nor more than every 10 minutes after it failed
  v_gap := case when w.zoom_series_error is not null and p_changed = 0 then interval '10 minutes' else interval '45 seconds' end;
  if w.zoom_series_tried_at is not null and w.zoom_series_tried_at > now() - v_gap then return; end if;
  update public.webinars set zoom_series_tried_at = now() where id = w.id;
  perform private.kick_zoom(jsonb_build_object('action', 'webinar_series', 'webinar_id', w.id, 'rule', v_rule));
end $$;

-- the webinar's coming date (registration open); a recurring-meeting webinar first makes all its dates
CREATE OR REPLACE FUNCTION private.webinar_ensure_next(p_webinar uuid, p_force boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w public.webinars;
  up public.events;
  last_d date;
  s record;
  tid uuid;
  eid uuid;
  cut interval;
  ch int := 0;
begin
  select * into w from public.webinars where id = p_webinar;
  if w.id is null or w.archived_at is not null then return null; end if;
  cut := make_interval(mins => coalesce(w.reg_close_minutes, 15));

  if private.webinar_series_mode(w.id) then
    if w.is_active then ch := private.webinar_make_dates(w.id); end if;
    begin perform private.webinar_series_kick(w.id, ch); exception when others then null; end;
    select e.id into eid from public.events e
     where e.webinar_id = w.id and not e.is_cancelled and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut > now()
     order by e.event_date, e.start_time limit 1;
    return eid;
  end if;

  select * into up from public.events e
   where e.webinar_id = w.id and not e.is_cancelled and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut > now()
   order by e.event_date, e.start_time limit 1;
  select max(e.event_date) into last_d from public.events e
   where e.webinar_id = w.id and not e.is_cancelled and ((e.event_date + e.start_time) at time zone 'Asia/Kolkata') - cut <= now();
  select * into s from private.webinar_next_slot(w, last_d);

  if up.id is not null then
    if s.d is null then
      update public.events set is_cancelled = true where id = up.id;
      return null;
    end if;
    update public.events
       set event_date = s.d, start_time = s.st, end_time = s.et, title = w.title, description = w.description,
           zoom_account_id = w.zoom_account_id, zoom_kind = 'meeting', business_id = w.business_id
     where id = up.id
       and (event_date, start_time, end_time, title, coalesce(description, ''), zoom_account_id, business_id)
           is distinct from (s.d, s.st, s.et, w.title, coalesce(w.description, ''), w.zoom_account_id, w.business_id);
    return up.id;
  end if;
  if not w.is_active or s.d is null then return null; end if;

  select id into tid from public.event_types where tenant_id = w.tenant_id and kind = 'webinar' order by is_active desc, sort_order limit 1;
  if tid is null then
    insert into public.event_types (tenant_id, name, kind, color, sort_order) values (w.tenant_id, 'Webinar', 'webinar', '#8b5cf6', 1)
    returning id into tid;
  end if;
  insert into public.events (tenant_id, business_id, type_id, title, event_date, start_time, end_time, description,
                             zoom_account_id, zoom_kind, webinar_id, series_id, created_by)
  values (w.tenant_id, w.business_id, tid, w.title, s.d, s.st, s.et, w.description,
          w.zoom_account_id, 'meeting', w.id, w.id, w.created_by)
  returning id into eid;
  return eid;
end $function$;

-- the dates of a recurring-meeting webinar are kept in Zoom by 'webinar_series', not one meeting each
CREATE OR REPLACE FUNCTION private.event_zoom_sync()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if coalesce(new.webinar_id, old.webinar_id) is not null and private.webinar_series_mode(coalesce(new.webinar_id, old.webinar_id)) then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.zoom_webinar_id is not null and old.zoom_account_id is not null then
      perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_webinar_id, 'kind', old.zoom_kind));
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.event_date, new.start_time, new.end_time, new.title, new.topic, new.is_cancelled, new.zoom_account_id, new.zoom_kind)
                          is not distinct from (old.event_date, old.start_time, old.end_time, old.title, old.topic, old.is_cancelled, old.zoom_account_id, old.zoom_kind)
     and new.zoom_webinar_id is not null then
    return new;
  end if;
  if new.zoom_account_id is not null and not new.is_cancelled and new.start_time is not null then
    perform private.kick_zoom(jsonb_build_object('action', 'sync', 'kind', 'event', 'id', new.id));
  elsif tg_op = 'UPDATE' and old.zoom_webinar_id is not null and old.zoom_account_id is not null
        and (new.is_cancelled or new.zoom_account_id is distinct from old.zoom_account_id) then
    perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_webinar_id, 'kind', old.zoom_kind, 'clear_event', new.id));
  end if;
  return new;
exception when others then
  return coalesce(new, old);
end $function$;

-- a deleted webinar: its coming dates are called off; a recurring-meeting one: its Zoom meeting is deleted
CREATE OR REPLACE FUNCTION private.webinar_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.archived_at is not null then
    if tg_op = 'UPDATE' and old.archived_at is null then
      update public.events set is_cancelled = true
       where webinar_id = new.id and not is_cancelled and ((event_date + start_time) at time zone 'Asia/Kolkata') > now();
      if new.zoom_series_id is not null and new.zoom_series_id not like 'pending:%' and new.zoom_account_id is not null then
        perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', new.zoom_account_id, 'zoom_id', new.zoom_series_id, 'kind', 'meeting'));
      end if;
    end if;
    return new;
  end if;
  -- only the sync's own bookkeeping changed: nothing to do
  if tg_op = 'UPDATE' and (to_jsonb(new) - array['zoom_series_id', 'zoom_series_rule', 'zoom_series_error', 'zoom_series_tried_at', 'updated_at'])
                          = (to_jsonb(old) - array['zoom_series_id', 'zoom_series_rule', 'zoom_series_error', 'zoom_series_tried_at', 'updated_at']) then
    return new;
  end if;
  perform private.webinar_ensure_next(new.id);
  return new;
end $function$;

-- for the Zoom function (service role): is this webinar one recurring Zoom meeting?
create or replace function public.webinar_series_on(p_webinar uuid)
returns boolean language sql stable security definer set search_path to ''
as $$ select private.webinar_series_mode(p_webinar) $$;
revoke execute on function public.webinar_series_on(uuid) from public, anon, authenticated;
grant execute on function public.webinar_series_on(uuid) to service_role;
