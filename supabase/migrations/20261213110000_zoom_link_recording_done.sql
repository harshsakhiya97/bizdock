-- A meeting with a pasted Zoom link whose Zoom recording is found (webhook or Check Zoom for recording) → Done
-- (only while it is still Scheduled: No-show / Cancelled / Done stay as they are). Add-only (function replaced).
create or replace function public.zoom_attach_recording(p_meeting uuid, p_integration uuid, p_rec jsonb)
returns text language plpgsql security definer set search_path to '' as $$
declare
  m record;
  v_uuid text := p_rec->>'uuid';
  v_files jsonb;
begin
  select id, tenant_id, created_by, title into m from public.meetings where id = p_meeting;
  if m.id is null or coalesce(v_uuid, '') = '' then return 'missing'; end if;
  if exists (select 1 from public.meeting_recordings r where r.tenant_id = m.tenant_id and r.zoom_uuid = v_uuid) then return 'already'; end if;
  select jsonb_agg(jsonb_build_object('id', f->'id', 'file_type', f->'file_type', 'recording_type', f->'recording_type',
           'file_size', f->'file_size', 'file_extension', f->'file_extension', 'download_url', f->'download_url'))
    into v_files
    from jsonb_array_elements(coalesce(p_rec->'recording_files', '[]'::jsonb)) f
   where f->>'file_type' in ('MP4', 'M4A', 'TRANSCRIPT') and f->>'download_url' is not null;
  if v_files is null then return 'no files'; end if;
  insert into public.meeting_recordings (tenant_id, meeting_id, source, title, zoom_uuid, zoom_files, recorded_at, duration_sec,
                                         copy_status, ai_status, created_by, zoom_account_id)
  values (m.tenant_id, m.id, 'zoom', coalesce(nullif(trim(p_rec->>'topic'), ''), m.title, 'Zoom recording'), v_uuid, v_files,
          (p_rec->>'start_time')::timestamptz, nullif(p_rec->>'duration', '')::int * 60, 'waiting', 'waiting', m.created_by, p_integration);
  -- it happened: Done
  update public.meetings set status = 'done' where id = m.id and status = 'scheduled';
  return 'added';
end $$;

revoke all on function public.zoom_attach_recording(uuid, uuid, jsonb) from public, anon, authenticated;

-- the pasted-link meetings that already got their Zoom recording
update public.meetings m set status = 'done'
 where m.status = 'scheduled' and m.link_zoom_id is not null
   and exists (select 1 from public.meeting_recordings r where r.meeting_id = m.id and r.source = 'zoom' and r.zoom_account_id is not null);
