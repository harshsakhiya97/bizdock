-- Notes typed on a recording (pointers, etc.) — shown in the app and on its shareable watch page
alter table public.meeting_recordings add column if not exists notes text;

-- anyone who can see the recording can write its notes (Zoom rows are otherwise read-only to people)
create or replace function public.recording_set_notes(p_id uuid, p_notes text)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare r public.meeting_recordings;
begin
  select * into r from public.meeting_recordings where id = p_id;
  if r.id is null or not private.is_member(r.tenant_id) or not (
    case when r.meeting_id is not null then private.has_permission(r.tenant_id, 'meetings', 'view') else private.can_see_event(r.event_id) end
  ) then
    raise exception 'Recording not found.';
  end if;
  update public.meeting_recordings set notes = nullif(btrim(p_notes), '') where id = p_id;
end $function$;
revoke all on function public.recording_set_notes(uuid, text) from public, anon;
grant execute on function public.recording_set_notes(uuid, text) to authenticated;
