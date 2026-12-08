-- Zoom recordings → Google Drive start as soon as the AI summary is done (no 20-minute wait).
-- 1 minute only, so the AI title written right after the summary is in the folder name.

create or replace function public.drive_candidates(p_limit integer default 5)
returns table(recording_id uuid, tenant_id uuid, zoom_account_id uuid, drive_integration_id uuid)
language sql stable security definer set search_path = '' as $$
  select r.id, r.tenant_id, coalesce(m.zoom_account_id, e.zoom_account_id), d.id
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
  join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled and d.owner_member_id is null
  where r.source = 'zoom' and r.drive_status is null
    and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '1 minute') or r.created_at < now() - interval '1 day')
  order by r.recorded_at desc nulls last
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
  )
$$;

revoke all on function public.drive_due() from public, anon, authenticated;
revoke all on function public.drive_candidates(int) from public, anon, authenticated;
