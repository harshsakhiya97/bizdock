-- Google Drive: "Connect Google Drive" (BizDock's Google app, the same OAuth client as Google Ads, scope .../auth/drive), the
-- Drive page in the client's CRM, and Zoom recordings copied into the client's Drive (every file Zoom gives, in
-- BizDock / Zoom Recordings / <Zoom account> / <YYYY-MM> / <DD Mon YYYY · title>), for Zoom accounts with
-- "Save recordings in Google Drive" on. The connection is the workspace's google_drive row in integrations; its Google
-- login lives in google_oauth_tokens (server only). Add-only.

-- a connect try: Google Ads (picks ad accounts) or Drive
alter table public.google_oauth_states add column if not exists kind text not null default 'ads';

-- a recording's copy in the client's Drive: waiting → copying → done (or error / gone = not on Zoom any more)
alter table public.meeting_recordings add column if not exists drive_status text;
alter table public.meeting_recordings add column if not exists drive_folder_id text;
alter table public.meeting_recordings add column if not exists drive_error text;
alter table public.meeting_recordings add column if not exists drive_at timestamptz;

-- each file of a recording to copy (one row per Zoom file), uploaded to Drive in pieces when big
create table if not exists public.drive_copy_files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  recording_id uuid not null references public.meeting_recordings(id) on delete cascade,
  source_key text not null,
  name text not null,
  mime text,
  size bigint,
  source_url text not null,
  status text not null default 'waiting',
  upload_url text,
  bytes_done bigint not null default 0,
  drive_file_id text,
  tries int not null default 0,
  error text,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (recording_id, source_key)
);
alter table public.drive_copy_files enable row level security;

-- the Drive folders BizDock made (path → folder id), so each is made once
create table if not exists public.drive_folders (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  path text not null,
  folder_id text not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, path)
);
alter table public.drive_folders enable row level security;
revoke all on public.drive_copy_files, public.drive_folders from anon, authenticated;

-- may the caller use the Drive page (view / add / edit / delete)
create or replace function public.can_use_drive(p_tenant uuid, p_action text) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_permission(p_tenant, 'drive', p_action) or private.has_permission(p_tenant, 'settings', 'edit')
$$;
revoke all on function public.can_use_drive(uuid, text) from public, anon;
grant execute on function public.can_use_drive(uuid, text) to authenticated;

-- is there Drive work: recordings of "save to Drive" Zoom accounts not looked at yet, or files waiting to upload
create or replace function public.drive_due() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.drive_copy_files f
    where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now())
  ) or exists (
    select 1
    from public.meeting_recordings r
    left join public.meetings m on m.id = r.meeting_id
    left join public.events e on e.id = r.event_id
    join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
    join public.integrations d on d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled
    where r.source = 'zoom' and r.drive_status is null and z.config->>'save_to_drive' = 'Yes'
  )
$$;
revoke all on function public.drive_due() from public, anon, authenticated;

select cron.schedule('drive-recordings', '*/2 * * * *', $$
  select private.kick_zoom_long('{"action":"drive"}'::jsonb) where public.drive_due();
$$);

-- recordings to look at for Drive (newest first), and claiming one file to upload
create or replace function public.drive_candidates(p_limit int default 5)
returns table (recording_id uuid, tenant_id uuid, zoom_account_id uuid, drive_integration_id uuid)
language sql stable security definer set search_path = '' as $$
  select r.id, r.tenant_id, coalesce(m.zoom_account_id, e.zoom_account_id), d.id
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
  join public.integrations d on d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled
  where r.source = 'zoom' and r.drive_status is null and z.config->>'save_to_drive' = 'Yes'
  order by r.recorded_at desc nulls last
  limit greatest(1, least(p_limit, 50));
$$;
revoke all on function public.drive_candidates(int) from public, anon, authenticated;

create or replace function public.drive_claim() returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select f.id into v from public.drive_copy_files f
  where f.status in ('waiting', 'copying') and f.tries < 5 and (f.lease_until is null or f.lease_until < now())
  order by f.created_at
  limit 1 for update skip locked;
  if v is not null then
    update public.drive_copy_files set lease_until = now() + interval '6 minutes' where id = v;
  end if;
  return v;
end $$;
revoke all on function public.drive_claim() from public, anon, authenticated;

-- integrations accepts the new provider google_drive (the same list plus it)
alter table public.integrations drop constraint integrations_provider_check;
alter table public.integrations add constraint integrations_provider_check check (provider = any (array['whatsapp','callyzer','zoom','voice_call','perisclaw','facebook_ads','razorpay','google_ads','gemini','hellorix','claude','tagmango','flexifunnels','google_drive']));
