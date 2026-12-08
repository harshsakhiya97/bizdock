-- Zoom accounts can delete a cloud recording from Zoom (to Zoom's trash) once all its files are in Google Drive
-- (config.zoom_delete_after_drive = 'Yes'; only recordings saved to Drive after config.zoom_delete_since).

alter table public.meeting_recordings
  add column if not exists zoom_deleted_at timestamptz,
  add column if not exists zoom_delete_error text,
  add column if not exists zoom_delete_tries int not null default 0;

create or replace function public.zoom_delete_candidates(p_limit integer default 10)
returns table(recording_id uuid, zoom_account_id uuid, zoom_uuid text)
language sql stable security definer set search_path = '' as $$
  select r.id, z.id, r.zoom_uuid
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id) and z.provider = 'zoom' and z.is_enabled
  where r.source = 'zoom' and r.drive_status = 'done' and r.zoom_deleted_at is null and r.zoom_uuid is not null
    and r.zoom_delete_tries < 5
    and z.config->>'zoom_delete_after_drive' = 'Yes'
    and r.drive_at > coalesce(nullif(z.config->>'zoom_delete_since', '')::timestamptz, 'infinity')
  order by r.drive_at
  limit greatest(1, least(p_limit, 50));
$$;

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
    join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
    where r.source = 'zoom' and r.drive_status is null
      and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '1 minute') or r.created_at < now() - interval '1 day')
  ) or exists (select 1 from public.zoom_delete_candidates(1))
$$;

revoke all on function public.drive_due() from public, anon, authenticated;
revoke all on function public.zoom_delete_candidates(int) from public, anon, authenticated;
