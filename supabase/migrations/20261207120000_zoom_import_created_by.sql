-- Fix: an imported Zoom recording's meeting failed to save (created_by is a team member, not a login), so every
-- auto-import since 3 Dec was refused. Now created_by = the member it's imported for.
create or replace function public.zoom_import_recording(p_account text, p_rec jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  w record;
  v_uuid text := p_rec->>'uuid';
  v_start timestamptz := (p_rec->>'start_time')::timestamptz;
  v_mins int := greatest(coalesce((p_rec->>'duration')::int, 1), 1);
  v_ist timestamp;
  v_end timestamp;
  v_files jsonb;
  v_meeting uuid;
  n int := 0;
  skipped int := 0;
begin
  if coalesce(p_account, '') = '' or coalesce(v_uuid, '') = '' or v_start is null then
    return jsonb_build_object('imported', 0, 'reason', 'missing account, uuid or start time');
  end if;
  v_ist := date_trunc('minute', v_start at time zone 'Asia/Kolkata');
  v_end := v_ist + make_interval(mins => v_mins);
  select jsonb_agg(jsonb_build_object('id', f->'id', 'file_type', f->'file_type', 'recording_type', f->'recording_type',
           'file_size', f->'file_size', 'file_extension', f->'file_extension', 'download_url', f->'download_url'))
    into v_files
    from jsonb_array_elements(coalesce(p_rec->'recording_files', '[]'::jsonb)) f
   where f->>'file_type' in ('MP4', 'M4A', 'TRANSCRIPT') and f->>'download_url' is not null;
  if v_files is null then
    return jsonb_build_object('imported', 0, 'reason', 'no video, audio or transcript');
  end if;
  for w in
    select wm.*, i.id as acc_id
      from public.zoom_watched_meetings wm
      join public.integrations i on i.id = wm.integration_id
     where i.provider = 'zoom' and i.is_enabled
       and (i.config->>'account_id' = p_account or i.config->>'zoom_account_id' = p_account)
       and wm.zoom_meeting_id = (p_rec->>'id')
  loop
    if exists (select 1 from public.meeting_recordings r where r.tenant_id = w.tenant_id and r.zoom_uuid = v_uuid) then
      skipped := skipped + 1;
      continue;
    end if;
    insert into public.meetings (tenant_id, kind, title, meeting_date, start_time, end_time, mode, link, status, created_by,
                                 assigned_to, members, zoom_account_id, zoom_import, rec_state, attendance_checked, agenda)
    values (w.tenant_id, 'team', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom meeting'), v_ist::date, v_ist::time,
            case when v_end::date > v_ist::date then time '23:59' else v_end::time end,
            'online', p_rec->>'share_url', 'done', w.member_id, w.member_id, array[w.member_id], w.acc_id, true, 'ready', true,
            'Zoom meeting ' || w.zoom_meeting_id)
    returning id into v_meeting;
    insert into public.meeting_recordings (tenant_id, meeting_id, source, title, zoom_uuid, zoom_files, recorded_at, duration_sec,
                                           copy_status, ai_status, created_by)
    values (w.tenant_id, v_meeting, 'zoom', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom recording'), v_uuid, v_files, v_start,
            (p_rec->>'duration')::int * 60, 'waiting', 'waiting', w.member_id);
    n := n + 1;
  end loop;
  return jsonb_build_object('imported', n, 'already', skipped);
end $function$;
