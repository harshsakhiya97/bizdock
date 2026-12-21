-- "Delete from Zoom after it is in Drive" (Zoom account switch zoom_delete_after_drive) now waits for BizDock Drive:
-- every file of the recording copied and checksum-checked there (bz_status = 'done'), the AI transcript / summary finished
-- (it reads the audio from Zoom when BizDock keeps no copy), and the client's own Drive copy (if any) no longer running.
-- Only recordings that came in, or were copied, after the switch was turned on (zoom_delete_since), as before.
create or replace function public.zoom_delete_candidates(p_limit integer default 10)
 returns table(recording_id uuid, zoom_account_id uuid, zoom_uuid text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select r.id, z.id, r.zoom_uuid
  from public.meeting_recordings r
  left join public.meetings m on m.id = r.meeting_id
  left join public.events e on e.id = r.event_id
  join public.integrations z on z.id = coalesce(r.zoom_account_id, m.zoom_account_id, e.zoom_account_id) and z.provider = 'zoom' and z.is_enabled
  where r.source = 'zoom' and r.zoom_deleted_at is null and r.zoom_uuid is not null
    and r.zoom_delete_tries < 5
    and r.bz_status = 'done'
    and r.ai_status in ('done', 'skipped', 'error')
    and coalesce(r.drive_status, '') not in ('waiting', 'copying')
    and z.config->>'zoom_delete_after_drive' = 'Yes'
    and coalesce(r.drive_at, r.created_at) > coalesce(nullif(z.config->>'zoom_delete_since', '')::timestamptz, 'infinity')
  order by coalesce(r.bz_at, r.drive_at, r.created_at)
  limit greatest(1, least(p_limit, 50));
$function$;

-- Pride: recordings play from BizDock Drive (calendar + share links). 'rec-no-storage' stays off until the player is tested.
update public.tenants
   set extra_pages = array_append(coalesce(extra_pages, '{}'), 'rec-drive-player')
 where name = 'Pride' and not ('rec-drive-player' = any(coalesce(extra_pages, '{}')));
