-- Zoom account → Settings → Manual import: one Zoom cloud recording (its JSON from Zoom's recordings list) → a Done
-- team meeting in the chosen member's calendar + a meeting_recordings row to copy, like auto-import, without adding the
-- meeting ID to the auto-import list. Only adds a function.
create or replace function public.zoom_import_recording_for(p_integration uuid, p_member uuid, p_rec jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_tenant uuid;
  v_uuid text := p_rec->>'uuid';
  v_start timestamptz := (p_rec->>'start_time')::timestamptz;
  v_mins int := greatest(coalesce((p_rec->>'duration')::int, 1), 1);
  v_ist timestamp;
  v_end timestamp;
  v_files jsonb;
  v_meeting uuid;
begin
  select i.tenant_id into v_tenant from public.integrations i where i.id = p_integration and i.provider = 'zoom';
  if v_tenant is null then
    return jsonb_build_object('imported', 0, 'reason', 'Zoom account not found');
  end if;
  if not exists (select 1 from public.tenant_members m where m.id = p_member and m.tenant_id = v_tenant) then
    return jsonb_build_object('imported', 0, 'reason', 'Team member not found');
  end if;
  if coalesce(v_uuid, '') = '' or v_start is null then
    return jsonb_build_object('imported', 0, 'reason', 'missing uuid or start time');
  end if;
  if exists (select 1 from public.meeting_recordings r where r.tenant_id = v_tenant and r.zoom_uuid = v_uuid) then
    return jsonb_build_object('imported', 0, 'already', 1);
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
  insert into public.meetings (tenant_id, kind, title, meeting_date, start_time, end_time, mode, link, status, created_by,
                               assigned_to, members, zoom_account_id, zoom_import, rec_state, attendance_checked, agenda)
  values (v_tenant, 'team', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom meeting'), v_ist::date, v_ist::time,
          case when v_end::date > v_ist::date then time '23:59' else v_end::time end,
          'online', p_rec->>'share_url', 'done', p_member, p_member, array[p_member], p_integration, true, 'ready', true,
          'Zoom meeting ' || (p_rec->>'id'))
  returning id into v_meeting;
  insert into public.meeting_recordings (tenant_id, meeting_id, source, title, zoom_uuid, zoom_files, recorded_at, duration_sec,
                                         copy_status, ai_status, created_by)
  values (v_tenant, v_meeting, 'zoom', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom recording'), v_uuid, v_files, v_start,
          (p_rec->>'duration')::int * 60, 'waiting', 'waiting', p_member);
  return jsonb_build_object('imported', 1);
end $function$;

revoke all on function public.zoom_import_recording_for(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.zoom_import_recording_for(uuid, uuid, jsonb) to service_role;
