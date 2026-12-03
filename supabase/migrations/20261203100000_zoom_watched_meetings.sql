-- Auto-import recordings: Zoom meeting IDs (made outside BizDock, e.g. someone's personal meeting) whose every cloud
-- recording is copied into a team member's account as its own Done team meeting. Zoom's "recording.completed"
-- webhook (edge function zoom-webhook) calls public.zoom_import_recording; the copy, transcript and AI summary are
-- done by the existing recording job (zoom rec_work).

create table if not exists public.zoom_watched_meetings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  integration_id uuid not null references public.integrations(id),
  zoom_meeting_id text not null check (zoom_meeting_id ~ '^[0-9]{9,12}$'),
  member_id uuid not null references public.tenant_members(id),
  created_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  unique (integration_id, zoom_meeting_id)
);

alter table public.zoom_watched_meetings enable row level security;

drop policy if exists "zoom_watched_meetings: read" on public.zoom_watched_meetings;
create policy "zoom_watched_meetings: read" on public.zoom_watched_meetings
  for select using (private.has_permission(tenant_id, 'settings', 'edit'));
drop policy if exists "zoom_watched_meetings: write" on public.zoom_watched_meetings;
create policy "zoom_watched_meetings: write" on public.zoom_watched_meetings
  for all using (private.has_permission(tenant_id, 'settings', 'edit'))
  with check (
    private.has_permission(tenant_id, 'settings', 'edit')
    and exists (select 1 from public.integrations i where i.id = integration_id and i.tenant_id = zoom_watched_meetings.tenant_id and i.provider = 'zoom')
    and exists (select 1 from public.tenant_members m where m.id = member_id and m.tenant_id = zoom_watched_meetings.tenant_id)
  );

grant select, insert, update, delete on public.zoom_watched_meetings to authenticated;

-- a meeting made from an imported recording: never synced to Zoom (it isn't a BizDock Zoom meeting)
alter table public.meetings add column if not exists zoom_import boolean not null default false;

update public.meetings set zoom_import = true
where agenda = 'Zoom meeting 82320530268 (viralsakhiyavideos@gmail.com)' and zoom_import = false;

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

-- Zoom's recording.completed (its payload.object) for a watched meeting ID → one Done team meeting per session in
-- the member's account + a meeting_recordings row to copy. Returns how many were imported.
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
  v_user uuid;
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
    select m.user_id into v_user from public.tenant_members m where m.id = w.member_id;
    insert into public.meetings (tenant_id, kind, title, meeting_date, start_time, end_time, mode, link, status, created_by,
                                 assigned_to, members, zoom_account_id, zoom_import, rec_state, attendance_checked, agenda)
    values (w.tenant_id, 'team', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom meeting'), v_ist::date, v_ist::time,
            case when v_end::date > v_ist::date then time '23:59' else v_end::time end,
            'online', p_rec->>'share_url', 'done', v_user, w.member_id, array[w.member_id], w.acc_id, true, 'ready', true,
            'Zoom meeting ' || w.zoom_meeting_id)
    returning id into v_meeting;
    insert into public.meeting_recordings (tenant_id, meeting_id, source, title, zoom_uuid, zoom_files, recorded_at, duration_sec,
                                           copy_status, ai_status, created_by)
    values (w.tenant_id, v_meeting, 'zoom', coalesce(nullif(trim(p_rec->>'topic'), ''), 'Zoom recording'), v_uuid, v_files, v_start,
            (p_rec->>'duration')::int * 60, 'waiting', 'waiting', v_user);
    n := n + 1;
  end loop;
  return jsonb_build_object('imported', n, 'already', skipped);
end $function$;

revoke all on function public.zoom_import_recording(text, jsonb) from public, anon, authenticated;
grant execute on function public.zoom_import_recording(text, jsonb) to service_role;

-- the first watched meeting: Viral's personal meeting on the Viral Sakhiya Videos account
insert into public.zoom_watched_meetings (tenant_id, integration_id, zoom_meeting_id, member_id)
select 'cfdf9009-0f78-4041-83c1-1975ce98e234', '346447ca-051c-46e9-b515-7d26881ac1e9', '82320530268', 'f24352de-e675-43ea-bfff-0e4440a734cf'
where exists (select 1 from public.integrations where id = '346447ca-051c-46e9-b515-7d26881ac1e9')
on conflict (integration_id, zoom_meeting_id) do nothing;
