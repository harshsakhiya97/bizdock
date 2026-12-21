-- "Remove BizDock's copy" only for workspaces that play recordings from BizDock Drive (flag rec-drive-player):
-- the others still play from BizDock's storage copy. Turned on (video + audio) for Pride after testing the Drive player.
create or replace function public.bz_cleanup_candidates(p_limit integer default 20)
 returns table(id uuid, local_path text, local_kind text, recording_id text)
 language sql
 stable security definer
 set search_path to ''
as $function$
  select b.id, b.local_path, b.local_kind, b.source_id
    from public.backup_files b
    join public.meeting_recordings r on r.id::text = b.source_id
    join public.tenants t on t.id = r.tenant_id and 'rec-drive-player' = any(coalesce(t.extra_pages, '{}'))
    cross join public.platform_drive d
   where d.id = 1 and d.status = 'connected' and d.cleanup in ('video', 'all')
     and b.source_table = 'meeting_recordings' and b.status = 'done' and b.verified_at is not null
     and b.cleaned_at is null and b.local_path is not null
     and (b.local_kind = 'video' or (d.cleanup = 'all' and b.local_kind = 'audio' and r.ai_status in ('done', 'skipped', 'error')))
     and r.bz_status = 'done'
     and (r.drive_status in ('done', 'gone', 'error') or (r.drive_status is null and r.created_at < now() - interval '2 days'))
   order by b.created_at
   limit greatest(1, least(p_limit, 100))
$function$;

update public.platform_drive set cleanup = 'all' where id = 1;
