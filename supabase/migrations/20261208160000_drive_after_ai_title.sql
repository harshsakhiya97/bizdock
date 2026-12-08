-- Zoom recordings → Drive: a recording waits until BizDock has written its summary (and AI has named an imported meeting by
-- its lead / attendees), so its Drive folder carries the meeting's final title. Functions only (same results as before).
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
    join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled
    where r.source = 'zoom' and r.drive_status is null
      and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '20 minutes') or r.created_at < now() - interval '1 day')
  )
$$;
revoke all on function public.drive_due() from public, anon, authenticated;

drop function if exists public.drive_candidates(int);
create function public.drive_candidates(p_limit int default 5)
returns table (recording_id uuid, tenant_id uuid, zoom_account_id uuid, drive_integration_id uuid)
language sql stable security definer set search_path = '' as $$
  select r.id, r.tenant_id, coalesce(m.zoom_account_id, e.zoom_account_id), d.id
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(m.zoom_account_id, e.zoom_account_id)
  join public.integrations d on d.id::text = z.config->>'drive_id' and d.tenant_id = r.tenant_id and d.provider = 'google_drive' and d.status = 'connected' and d.is_enabled
  where r.source = 'zoom' and r.drive_status is null
    and (r.ai_status in ('skipped', 'error') or (r.ai_status = 'done' and coalesce(r.ai_at, r.created_at) < now() - interval '20 minutes') or r.created_at < now() - interval '1 day')
  order by r.recorded_at desc nulls last
  limit greatest(1, least(p_limit, 50));
$$;
revoke all on function public.drive_candidates(int) from public, anon, authenticated;
