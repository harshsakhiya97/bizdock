-- BizDock Drive: BizDock's own Google Drive (the admin connects it once, picks a root folder) keeps a copy of every
-- recording, per client:  <root>/<client>/<Zoom | Callyzer Recording | AI Call Recording>/<yyyy-mm>/…
--   * Zoom: every file Zoom gives (all video layouts, per-person audio, transcript, chat, summary …) — straight from
--     Zoom; when Zoom doesn't have it any more, BizDock's own copy (video / audio)
--   * Callyzer: BizDock's copy of each call recording (bucket call-recordings)
--   * AI calls (HelloRix): the call's recording link
-- A recording goes to the client's own Drive only after it is in BizDock Drive, and is deleted from Zoom only after
-- both. "Remove BizDock's copy" (admin, off by default): once Google reports the same checksum (or, for files stored in
-- parts, the same size and the same first and last 4 MB), BizDock's storage copy of the meeting video (or video and
-- audio) is removed. Call recordings are never removed. Add-only.

-- the connection (one row)
create table if not exists public.platform_drive (
  id int primary key default 1 check (id = 1),
  google_email text,
  root_folder_id text,
  root_folder_name text,
  status text not null default 'off',            -- off | connected | error
  last_error text,
  cleanup text not null default 'off' check (cleanup in ('off', 'video', 'all')),
  migrate_old boolean not null default false,    -- also copy what came before it was connected
  connected_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.platform_drive enable row level security;
drop policy if exists platform_drive_owner_read on public.platform_drive;
create policy platform_drive_owner_read on public.platform_drive for select to authenticated using (private.is_platform_owner());

-- its Google login (server only)
create table if not exists public.platform_drive_token (
  id int primary key default 1 check (id = 1),
  refresh_token text not null,
  updated_at timestamptz not null default now()
);
alter table public.platform_drive_token enable row level security;

-- Connect: one try (the popup), server only
create table if not exists public.platform_drive_states (
  id text primary key,
  user_id uuid not null,
  back text,
  result jsonb,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.platform_drive_states enable row level security;

-- each client's folder (by id: renaming the workspace keeps its folder)
create table if not exists public.platform_drive_tenants (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  folder_id text not null,
  name text,
  created_at timestamptz not null default now()
);
alter table public.platform_drive_tenants enable row level security;
drop policy if exists platform_drive_tenants_owner_read on public.platform_drive_tenants;
create policy platform_drive_tenants_owner_read on public.platform_drive_tenants for select to authenticated using (private.is_platform_owner());

-- every file to copy
create table if not exists public.backup_files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('zoom', 'callyzer', 'ai_call')),
  source_table text not null,                    -- meeting_recordings | callyzer_team_calls | ai_calls
  source_id text not null,
  source_key text not null,
  name text not null,
  mime text,
  size bigint,
  source_url text not null,                      -- a Zoom download link | bucket:<bucket>/<path> | text:<field> | https link
  folder text[] not null,                        -- under the client's folder, e.g. {Zoom,2026-12,<meeting>}
  old boolean not null default false,            -- came before BizDock Drive was connected (copied after the new ones)
  status text not null default 'waiting',        -- waiting | copying | done | error
  upload_url text,
  bytes_done bigint not null default 0,
  drive_file_id text,
  drive_md5 text,
  drive_size bigint,
  tries int not null default 0,
  error text,
  lease_until timestamptz,
  local_path text,                               -- BizDock's own copy of this same file (bucket/path), for Remove BizDock's copy
  local_kind text,                               -- video | audio
  verified_at timestamptz,
  verify_note text,
  cleaned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_table, source_id, source_key)
);
create index if not exists backup_files_todo on public.backup_files (status, old, created_at) where status in ('waiting', 'copying');
create index if not exists backup_files_source on public.backup_files (source_table, source_id);
alter table public.backup_files enable row level security;
drop policy if exists backup_files_owner_read on public.backup_files;
create policy backup_files_owner_read on public.backup_files for select to authenticated using (private.is_platform_owner());

-- a recording's place in BizDock Drive
alter table public.meeting_recordings add column if not exists bz_status text;        -- null | listed | done | error
alter table public.meeting_recordings add column if not exists bz_at timestamptz;
alter table public.meeting_recordings add column if not exists bz_error text;
alter table public.meeting_recordings add column if not exists bz_folder_id text;

/** BizDock Drive is connected and has its folder */
create or replace function public.bz_ready() returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.platform_drive where status = 'connected' and root_folder_id is not null)
$$;

/** this recording still has to reach BizDock Drive first (connected, and it is one BizDock Drive copies) */
create or replace function public.bz_blocks(p_created timestamptz, p_status text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.platform_drive d
     where d.id = 1 and d.status = 'connected' and d.root_folder_id is not null
       and (d.migrate_old or p_created >= d.connected_at)
       and coalesce(p_status, '') not in ('done', 'error')
  )
$$;

/** Callyzer and AI call recordings not in the list yet (new ones; older ones too once "copy existing" is on) */
create or replace function public.bz_enqueue() returns int
language plpgsql security definer set search_path to '' as $$
declare
  d record;
  n int := 0;
  k int;
begin
  select * into d from public.platform_drive where id = 1;
  if d.id is null or d.status <> 'connected' or d.root_folder_id is null then return 0; end if;
  insert into public.backup_files (tenant_id, kind, source_table, source_id, source_key, name, mime, size, source_url, folder, old, local_path)
  select c.tenant_id, 'callyzer', 'callyzer_team_calls', c.tenant_id::text || '|' || c.external_id, 'audio',
         left(to_char(c.started_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24.MI') || ' ' ||
              regexp_replace(coalesce(nullif(trim(c.emp_name), ''), 'Call') || ' - ' || coalesce(c.client_number, '') ||
              coalesce(' (' || nullif(trim(c.call_type), '') || ')', ''), '[\\/:*?"<>|]+', '-', 'g'), 180)
           || '.' || coalesce(nullif(substring(c.recording_path from '\.([A-Za-z0-9]{2,4})$'), ''), 'mp3'),
         case when c.recording_path ilike '%.mp3' then 'audio/mpeg' when c.recording_path ilike '%.m4a' then 'audio/mp4' else null end,
         nullif((select (o.metadata->>'size')::bigint from storage.objects o where o.bucket_id = 'call-recordings' and o.name = c.recording_path), 0),
         'bucket:call-recordings/' || c.recording_path,
         array['Callyzer Recording', to_char(c.started_at at time zone 'Asia/Kolkata', 'YYYY-MM')],
         coalesce(c.started_at < d.connected_at, true),
         null
    from public.callyzer_team_calls c
   where c.recording_path is not null and c.tenant_id is not null and c.started_at is not null
     and (d.migrate_old or c.started_at >= d.connected_at)
     and not exists (select 1 from public.backup_files b where b.source_table = 'callyzer_team_calls'
                      and b.source_id = c.tenant_id::text || '|' || c.external_id and b.source_key = 'audio')
  on conflict do nothing;
  get diagnostics k = row_count; n := n + k;

  insert into public.backup_files (tenant_id, kind, source_table, source_id, source_key, name, mime, size, source_url, folder, old)
  select a.tenant_id, 'ai_call', 'ai_calls', a.id::text, 'audio',
         left(to_char(a.placed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24.MI') || ' ' ||
              regexp_replace(coalesce(nullif(trim(a.to_name), ''), 'Call') || ' - ' || coalesce(a.to_phone, ''), '[\\/:*?"<>|]+', '-', 'g'), 180)
           || '.' || coalesce(nullif(lower(substring(a.recording_url from '\.([A-Za-z0-9]{2,4})(\?|$)')), ''), 'mp3'),
         null, null, a.recording_url,
         array['AI Call Recording', to_char(a.placed_at at time zone 'Asia/Kolkata', 'YYYY-MM')],
         coalesce(a.placed_at < d.connected_at, true)
    from public.ai_calls a
   where a.recording_url ~ '^https?://' and a.final
     and (d.migrate_old or a.placed_at >= d.connected_at)
     and not exists (select 1 from public.backup_files b where b.source_table = 'ai_calls' and b.source_id = a.id::text and b.source_key = 'audio')
  on conflict do nothing;
  get diagnostics k = row_count; n := n + k;
  return n;
end $$;

/** meeting recordings whose files still need listing (the zoom function asks Zoom for every file) */
create or replace function public.bz_list_candidates(p_limit int default 5)
returns table (recording_id uuid) language sql stable security definer set search_path to '' as $$
  select r.id
    from public.meeting_recordings r, public.platform_drive d
   where d.id = 1 and d.status = 'connected' and d.root_folder_id is not null
     and r.source = 'zoom' and r.bz_status is null
     and r.copy_status in ('done', 'error')
     and (d.migrate_old or r.created_at >= d.connected_at)
   order by (r.created_at < d.connected_at), r.created_at desc
   limit greatest(1, least(p_limit, 50))
$$;

/** the next file to copy (new ones first), leased for 6 minutes */
create or replace function public.bz_claim() returns uuid
language plpgsql security definer set search_path to '' as $$
declare v uuid;
begin
  select f.id into v from public.backup_files f
   where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now())
   order by f.old, f.created_at
   limit 1 for update skip locked;
  if v is not null then
    update public.backup_files set lease_until = now() + interval '6 minutes' where id = v;
  end if;
  return v;
end $$;

/** "Remove BizDock's copy": files in BizDock Drive, checked, whose storage copy can go (the setting; a meeting's audio
 *  only after its AI transcript; only once the client's own Drive has it too, or it has none) */
create or replace function public.bz_cleanup_candidates(p_limit int default 20)
returns table (id uuid, local_path text, local_kind text, recording_id text)
language sql stable security definer set search_path to '' as $$
  select b.id, b.local_path, b.local_kind, b.source_id
    from public.backup_files b
    join public.meeting_recordings r on r.id::text = b.source_id
    cross join public.platform_drive d
   where d.id = 1 and d.status = 'connected' and d.cleanup in ('video', 'all')
     and b.source_table = 'meeting_recordings' and b.status = 'done' and b.verified_at is not null
     and b.cleaned_at is null and b.local_path is not null
     and (b.local_kind = 'video' or (d.cleanup = 'all' and b.local_kind = 'audio' and r.ai_status in ('done', 'skipped', 'error')))
     and r.bz_status = 'done'
     and (r.drive_status in ('done', 'gone', 'error') or (r.drive_status is null and r.created_at < now() - interval '2 days'))
   order by b.created_at
   limit greatest(1, least(p_limit, 100))
$$;

/** anything for the BizDock Drive run to do */
create or replace function public.bz_due() returns boolean
language sql stable security definer set search_path to '' as $$
  select public.bz_ready() and (
    exists (select 1 from public.backup_files f where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now()))
    or exists (select 1 from public.bz_list_candidates(1))
    or exists (select 1 from public.bz_cleanup_candidates(1))
  )
$$;

-- the client's own Drive, and Delete from Zoom: only after BizDock Drive has it (when BizDock Drive is connected)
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
    and not public.bz_blocks(r.created_at, r.bz_status)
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
    and not public.bz_blocks(r.created_at, r.bz_status)
    and z.config->>'zoom_delete_after_drive' = 'Yes'
    and r.drive_at > coalesce(nullif(z.config->>'zoom_delete_since', '')::timestamptz, 'infinity')
  order by r.drive_at
  limit greatest(1, least(p_limit, 50));
$function$;

-- ---- admin (platform owners) ----
create or replace function public.admin_platform_drive_settings(p_cleanup text default null, p_migrate boolean default null)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not private.is_platform_owner() then raise exception 'Not allowed'; end if;
  if p_cleanup is not null and p_cleanup not in ('off', 'video', 'all') then raise exception 'Unknown setting'; end if;
  insert into public.platform_drive (id) values (1) on conflict do nothing;
  update public.platform_drive
     set cleanup = coalesce(p_cleanup, cleanup), migrate_old = coalesce(p_migrate, migrate_old), updated_at = now()
   where id = 1;
end $$;

/** how far the copying is: per client and kind */
create or replace function public.admin_platform_drive_progress()
returns table (tenant_name text, kind text, files bigint, done bigint, waiting bigint, failed bigint, bytes bigint, bytes_done bigint, cleaned bigint, cleaned_bytes bigint, last_error text)
language sql stable security definer set search_path to '' as $$
  select t.name, b.kind, count(*), count(*) filter (where b.status = 'done'), count(*) filter (where b.status in ('waiting', 'copying') and b.tries < 5),
         count(*) filter (where b.status = 'error' or b.tries >= 5),
         coalesce(sum(b.size), 0), coalesce(sum(b.size) filter (where b.status = 'done'), 0),
         count(*) filter (where b.cleaned_at is not null),
         coalesce(sum(b.size) filter (where b.cleaned_at is not null), 0),
         (array_agg(b.error order by b.updated_at desc) filter (where b.error is not null))[1]
    from public.backup_files b join public.tenants t on t.id = b.tenant_id
   where private.is_platform_owner()
   group by t.name, b.kind
   order by t.name, b.kind
$$;

revoke all on function public.bz_enqueue() from public, anon, authenticated;
revoke all on function public.bz_list_candidates(int) from public, anon, authenticated;
revoke all on function public.bz_claim() from public, anon, authenticated;
revoke all on function public.bz_cleanup_candidates(int) from public, anon, authenticated;
revoke all on function public.bz_due() from public, anon, authenticated;
revoke all on function public.bz_blocks(timestamptz, text) from public, anon, authenticated;
grant execute on function public.admin_platform_drive_settings(text, boolean) to authenticated;
grant execute on function public.admin_platform_drive_progress() to authenticated;

-- every 2 minutes: list new call recordings, then copy (the zoom function, up to ~4.5 minutes a run)
select cron.unschedule('bizdock-drive') where exists (select 1 from cron.job where jobname = 'bizdock-drive');
select cron.schedule('bizdock-drive', '*/2 * * * *', $cron$
  select public.bz_enqueue();
  select private.kick_zoom_long('{"action":"bz_work"}'::jsonb) where public.bz_due();
$cron$);
