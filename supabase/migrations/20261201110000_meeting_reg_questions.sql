-- Registration questions of a meeting that needs registration (sent to Zoom): [{title, type: 'short'|'single', required, answers[]}]
alter table public.meetings add column if not exists reg_questions jsonb not null default '[]'::jsonb;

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

drop trigger if exists meetings_zoom_upd on public.meetings;
create trigger meetings_zoom_upd after update of meeting_date, start_time, end_time, mode, status, zoom_account_id, title, needs_registration, reg_questions on public.meetings
  for each row execute function private.meeting_zoom_sync();
