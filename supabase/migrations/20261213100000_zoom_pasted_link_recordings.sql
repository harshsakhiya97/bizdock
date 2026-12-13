-- A meeting with a pasted Zoom link (Zoom dropdown "No Zoom — paste a link") gets that meeting's cloud recording:
--  * meetings.link_zoom_id: the meeting ID read from the pasted link (only when BizDock didn't create the Zoom meeting itself,
--    so cancelling / deleting such a meeting never touches Zoom)
--  * meeting_recordings.zoom_account_id: the Zoom account a recording came from (a pasted-link meeting has no zoom_account_id —
--    setting one would make BizDock create a Zoom meeting)
--  * Zoom's recording.completed webhook first attaches the recording to that meeting (same ID, closest start, ±1 day),
--    else Auto-import recordings as before
-- Add-only.

alter table public.meetings add column if not exists link_zoom_id text;
alter table public.meeting_recordings add column if not exists zoom_account_id uuid;
create index if not exists meetings_link_zoom_id_idx on public.meetings (tenant_id, link_zoom_id) where link_zoom_id is not null;

create or replace function private.meeting_link_zoom_id() returns trigger
language plpgsql set search_path to '' as $$
begin
  new.link_zoom_id := case
    when new.zoom_meeting_id is null and coalesce(new.zoom_import, false) = false
      then substring(coalesce(new.link, '') from 'zoom\.us/(?:j|w|s|wc/join|wc)/(\d{9,12})')
  end;
  return new;
end $$;

drop trigger if exists meetings_link_zoom_id on public.meetings;
create trigger meetings_link_zoom_id before insert or update of link, zoom_meeting_id, zoom_import on public.meetings
  for each row execute function private.meeting_link_zoom_id();

-- the meetings that already have a pasted link
update public.meetings
   set link_zoom_id = substring(link from 'zoom\.us/(?:j|w|s|wc/join|wc)/(\d{9,12})')
 where zoom_meeting_id is null and coalesce(zoom_import, false) = false
   and link ~ 'zoom\.us/(j|w|s|wc)/' and link_zoom_id is null;

/** the workspace's meeting with this pasted Zoom ID closest to when the recording started (within 12 hours) */
create or replace function public.zoom_link_meeting_for(p_tenant uuid, p_zoom_id text, p_start timestamptz)
returns uuid language sql stable security definer set search_path to '' as $$
  select m.id
    from public.meetings m
   where m.tenant_id = p_tenant and m.link_zoom_id = p_zoom_id
     and m.zoom_meeting_id is null and coalesce(m.zoom_import, false) = false and m.status <> 'cancelled'
     and m.meeting_date between (p_start at time zone 'Asia/Kolkata')::date - 1 and (p_start at time zone 'Asia/Kolkata')::date + 1
     and abs(extract(epoch from ((m.meeting_date + coalesce(m.start_time, time '00:00')) - (p_start at time zone 'Asia/Kolkata')))) <= 12 * 3600
   order by abs(extract(epoch from ((m.meeting_date + coalesce(m.start_time, time '00:00')) - (p_start at time zone 'Asia/Kolkata'))))
   limit 1
$$;

/** a Zoom cloud recording (Zoom's JSON) → a recording of that meeting; 'already' when the workspace has it */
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
  return 'added';
end $$;

create or replace function public.zoom_import_recording(p_account text, p_rec jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w record;
  acc record;
  v_uuid text := p_rec->>'uuid';
  v_start timestamptz := (p_rec->>'start_time')::timestamptz;
  v_mins int := greatest(coalesce((p_rec->>'duration')::int, 1), 1);
  v_ist timestamp;
  v_end timestamp;
  v_files jsonb;
  v_meeting uuid;
  v_linked uuid;
  v_done uuid[] := '{}';
  v_res text;
  n int := 0;
  linked int := 0;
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
  -- 1. a meeting someone made in BizDock with this meeting's Zoom link pasted → that meeting gets the recording
  for acc in
    select i.id, i.tenant_id from public.integrations i
     where i.provider = 'zoom' and i.is_enabled
       and (i.config->>'account_id' = p_account or i.config->>'zoom_account_id' = p_account)
  loop
    if acc.tenant_id = any(v_done) then continue; end if;
    v_linked := public.zoom_link_meeting_for(acc.tenant_id, p_rec->>'id', v_start);
    if v_linked is null then continue; end if;
    v_res := public.zoom_attach_recording(v_linked, acc.id, p_rec);
    if v_res = 'added' then linked := linked + 1; elsif v_res = 'already' then skipped := skipped + 1; end if;
    v_done := v_done || acc.tenant_id;
  end loop;
  -- 2. Auto-import recordings (a new meeting for the member), in the other workspaces
  for w in
    select wm.*, i.id as acc_id
      from public.zoom_watched_meetings wm
      join public.integrations i on i.id = wm.integration_id
     where i.provider = 'zoom' and i.is_enabled
       and (i.config->>'account_id' = p_account or i.config->>'zoom_account_id' = p_account)
       and wm.zoom_meeting_id = (p_rec->>'id')
  loop
    if w.tenant_id = any(v_done) then continue; end if;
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
  return jsonb_build_object('imported', n, 'linked', linked, 'already', skipped);
end $function$;

-- Drive copy and delete-from-Zoom: the recording's own Zoom account first (pasted-link meetings)
create or replace function public.drive_candidates(p_limit integer default 5)
 RETURNS TABLE(recording_id uuid, tenant_id uuid, zoom_account_id uuid, drive_integration_id uuid)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
  select r.id, r.tenant_id, coalesce(r.zoom_account_id, m.zoom_account_id, e.zoom_account_id), d.id
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(r.zoom_account_id, m.zoom_account_id, e.zoom_account_id)
  join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
  where r.source = 'zoom' and r.drive_status is null
    and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '1 minute') or r.created_at < now() - interval '1 day')
  order by r.recorded_at desc nulls last
  limit greatest(1, least(p_limit, 50));
$function$;

create or replace function public.zoom_delete_candidates(p_limit integer default 10)
 RETURNS TABLE(recording_id uuid, zoom_account_id uuid, zoom_uuid text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
  select r.id, z.id, r.zoom_uuid
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(r.zoom_account_id, m.zoom_account_id, e.zoom_account_id) and z.provider = 'zoom' and z.is_enabled
  where r.source = 'zoom' and r.drive_status = 'done' and r.zoom_deleted_at is null and r.zoom_uuid is not null
    and r.zoom_delete_tries < 5
    and z.config->>'zoom_delete_after_drive' = 'Yes'
    and r.drive_at > coalesce(nullif(z.config->>'zoom_delete_since', '')::timestamptz, 'infinity')
  order by r.drive_at
  limit greatest(1, least(p_limit, 50));
$function$;

create or replace function public.drive_due()
 RETURNS boolean
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
  select exists (
    select 1 from public.drive_copy_files f
    where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now())
  ) or exists (
    select 1
    from public.meeting_recordings r
    left join public.meetings m on m.id = r.meeting_id
    left join public.events e on e.id = r.event_id
    join public.integrations z on z.id = coalesce(r.zoom_account_id, m.zoom_account_id, e.zoom_account_id)
    join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
    where r.source = 'zoom' and r.drive_status is null
      and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '1 minute') or r.created_at < now() - interval '1 day')
  ) or exists (select 1 from public.zoom_delete_candidates(1))
$function$;

revoke all on function public.zoom_link_meeting_for(uuid, text, timestamptz) from public, anon, authenticated;
revoke all on function public.zoom_attach_recording(uuid, uuid, jsonb) from public, anon, authenticated;
