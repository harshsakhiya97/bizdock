-- An imported Zoom recording (meetings.zoom_import): once its AI summary is written, its meeting is renamed
-- "<who it was with> - <purpose>" by the zoom-webhook function (action 'title', Gemini).
create or replace function private.zoom_import_title()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if new.ai_status = 'done' and old.ai_status is distinct from 'done' and new.meeting_id is not null
     and exists (select 1 from public.meetings m where m.id = new.meeting_id and m.zoom_import) then
    perform net.http_post(
      url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom-webhook',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
      body := jsonb_build_object('action', 'title', 'recording_id', new.id),
      timeout_milliseconds := 60000
    );
  end if;
  return new;
exception when others then
  return new;
end $function$;

drop trigger if exists meeting_recordings_zoom_import_title on public.meeting_recordings;
create trigger meeting_recordings_zoom_import_title
  after update of ai_status on public.meeting_recordings
  for each row execute function private.zoom_import_title();
