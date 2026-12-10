-- A Zoom meeting takes its real time from its recording: start = the first recording's start, end = the last one's
-- end (India time), on the same day only. Zoom isn't told (the meeting already happened). Only adds a function and
-- a trigger; meeting_zoom_sync gains one early return.
create or replace function private.meeting_zoom_sync()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if tg_op = 'DELETE' then
    if old.zoom_meeting_id is not null and old.zoom_account_id is not null then
      perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_meeting_id, 'kind', 'meeting')
        || case when old.series_id is not null and old.zoom_occurrence_id is not null then jsonb_build_object('occurrence', old.zoom_occurrence_id) else '{}'::jsonb end);
    end if;
    return old;
  end if;
  -- the time was set from the meeting's Zoom recording (it already happened): nothing to change on Zoom
  if current_setting('bizdock.time_from_recording', true) = '1' then
    return new;
  end if;
  -- imported from a Zoom recording: its Zoom account is only for copying the files
  if new.zoom_import then
    return new;
  end if;
  if tg_op = 'INSERT' and new.series_id is not null
     and new.meeting_date > (select min(m.meeting_date) from public.meetings m where m.series_id = new.series_id) then
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.meeting_date, new.start_time, new.end_time, new.mode, new.status, new.zoom_account_id, new.title, new.needs_registration, new.reg_questions)
                          is not distinct from (old.meeting_date, old.start_time, old.end_time, old.mode, old.status, old.zoom_account_id, old.title, old.needs_registration, old.reg_questions)
     and new.zoom_meeting_id is not null then
    return new;
  end if;
  if new.zoom_account_id is not null and new.mode = 'online' and new.status <> 'cancelled' then
    perform private.kick_zoom(jsonb_build_object('action', 'sync', 'kind', 'meeting', 'id', new.id));
  elsif tg_op = 'UPDATE' and old.zoom_meeting_id is not null and old.zoom_account_id is not null
        and (new.status = 'cancelled' or new.mode <> 'online' or new.zoom_account_id is distinct from old.zoom_account_id) then
    perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_meeting_id, 'kind', 'meeting', 'clear', new.id)
      || case when old.series_id is not null and old.zoom_occurrence_id is not null then jsonb_build_object('occurrence', old.zoom_occurrence_id) else '{}'::jsonb end);
  end if;
  return new;
exception when others then
  return coalesce(new, old);
end $function$;

create or replace function private.meeting_time_from_recording()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_s timestamptz;
  v_e timestamptz;
  s timestamp;
  e timestamp;
begin
  if new.meeting_id is null or new.source is distinct from 'zoom' or new.recorded_at is null then
    return new;
  end if;
  select min(r.recorded_at), max(r.recorded_at + make_interval(secs => greatest(coalesce(r.duration_sec, 60), 60)))
    into v_s, v_e
    from public.meeting_recordings r
   where r.meeting_id = new.meeting_id and r.source = 'zoom' and r.recorded_at is not null;
  s := date_trunc('minute', v_s at time zone 'Asia/Kolkata');
  e := date_trunc('minute', v_e at time zone 'Asia/Kolkata');
  perform set_config('bizdock.time_from_recording', '1', true);
  update public.meetings m
     set start_time = s::time,
         end_time = case when e::date > s::date then time '23:59' else e::time end
   where m.id = new.meeting_id
     and m.status <> 'cancelled'
     and m.meeting_date = s::date
     and (m.start_time, m.end_time) is distinct from (s::time, case when e::date > s::date then time '23:59' else e::time end);
  perform set_config('bizdock.time_from_recording', '', true);
  return new;
exception when others then
  perform set_config('bizdock.time_from_recording', '', true);
  return new;
end $function$;

drop trigger if exists meeting_recordings_time on public.meeting_recordings;
create trigger meeting_recordings_time
  after insert or update of recorded_at, duration_sec on public.meeting_recordings
  for each row execute function private.meeting_time_from_recording();
