-- A lead meeting may have a title too; it is the Zoom meeting's name, so a title change renames the Zoom meeting
create or replace function private.meeting_zoom_sync()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if tg_op = 'DELETE' then
    if old.zoom_meeting_id is not null and old.zoom_account_id is not null then
      perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_meeting_id, 'kind', 'meeting'));
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.meeting_date, new.start_time, new.end_time, new.mode, new.status, new.zoom_account_id, new.title)
                          is not distinct from (old.meeting_date, old.start_time, old.end_time, old.mode, old.status, old.zoom_account_id, old.title)
     and new.zoom_meeting_id is not null then
    return new;
  end if;
  if new.zoom_account_id is not null and new.mode = 'online' and new.status <> 'cancelled' then
    perform private.kick_zoom(jsonb_build_object('action', 'sync', 'kind', 'meeting', 'id', new.id));
  elsif tg_op = 'UPDATE' and old.zoom_meeting_id is not null and old.zoom_account_id is not null
        and (new.status = 'cancelled' or new.mode <> 'online' or new.zoom_account_id is distinct from old.zoom_account_id) then
    perform private.kick_zoom(jsonb_build_object('action', 'delete', 'account', old.zoom_account_id, 'zoom_id', old.zoom_meeting_id, 'kind', 'meeting', 'clear', new.id));
  end if;
  return new;
exception when others then
  return coalesce(new, old);
end $function$;

drop trigger if exists meetings_zoom_upd on public.meetings;
create trigger meetings_zoom_upd after update of meeting_date, start_time, end_time, mode, status, zoom_account_id, title on public.meetings
  for each row execute function private.meeting_zoom_sync();
