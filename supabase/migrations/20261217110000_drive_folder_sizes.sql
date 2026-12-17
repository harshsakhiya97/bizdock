-- Drive page: folder sizes kept (Google Drive has no folder sizes: every file inside has to be added up). A folder's
-- size is counted once (on the page for up to 15 s, then in the background until done), shown at once afterwards, and
-- counted again in the background when it is over 1 hour old (folders opened in the last 3 days: every 6 hours), and
-- after BizDock's Drive page adds, moves or deletes something in it. Add-only.
create table if not exists public.drive_folder_sizes (
  integration_id uuid not null references public.integrations(id) on delete cascade,
  folder_id text not null,
  bytes bigint not null default 0,
  files int not null default 0,
  folders int not null default 0,
  complete boolean not null default false,       -- bytes / files / folders are a finished count
  counted_at timestamptz,
  scan jsonb,                                    -- a count in progress (or asked for): what is left to look through
  lease_until timestamptz,
  opened_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (integration_id, folder_id)
);
alter table public.drive_folder_sizes enable row level security;

/** a fresh count of a folder */
create or replace function public.drive_size_scan(p_folder text) returns jsonb
language sql immutable set search_path to '' as $$
  select jsonb_build_object('todo', jsonb_build_array(p_folder), 'batch', '[]'::jsonb, 'page', '', 'top', true, 'bytes', 0, 'files', 0, 'folders', 0)
$$;

/** these folders changed (BizDock's Drive page added, moved or deleted something): counted again */
create or replace function public.drive_sizes_dirty(p_integration uuid, p_ids text[]) returns void
language sql security definer set search_path to '' as $$
  update public.drive_folder_sizes set scan = public.drive_size_scan(folder_id), updated_at = now()
   where integration_id = p_integration and folder_id = any(p_ids) and scan is null
$$;

/** one count at a time per folder (the page and the background) */
create or replace function public.drive_size_claim(p_integration uuid, p_folder text, p_secs int) returns boolean
language plpgsql security definer set search_path to '' as $$
begin
  update public.drive_folder_sizes set lease_until = now() + make_interval(secs => p_secs)
   where integration_id = p_integration and folder_id = p_folder and (lease_until is null or lease_until < now());
  return found;
end $$;

revoke all on function public.drive_sizes_dirty(uuid, text[]) from public, anon, authenticated;
revoke all on function public.drive_size_claim(uuid, text, int) from public, anon, authenticated;

create or replace function private.kick_google_drive(p_body jsonb) returns void
language sql security definer set search_path to '' as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/google-drive',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := p_body,
    timeout_milliseconds := 150000
  );
$$;

-- every 2 minutes: folders opened lately whose size is old → counted again; counts in progress carried on
select cron.unschedule('drive-folder-sizes') where exists (select 1 from cron.job where jobname = 'drive-folder-sizes');
select cron.schedule('drive-folder-sizes', '*/2 * * * *', $cron$
  update public.drive_folder_sizes set scan = public.drive_size_scan(folder_id), updated_at = now()
   where scan is null and complete and counted_at < now() - interval '6 hours' and opened_at > now() - interval '3 days';
  select private.kick_google_drive('{"action":"size_work"}'::jsonb)
   where exists (select 1 from public.drive_folder_sizes where scan is not null and (lease_until is null or lease_until < now()));
$cron$);

-- BizDock Drive (admin → Drive) keeps its sizes here too, under integration_id 00000000-0000-0000-0000-00000000b0d0
-- (it isn't a client's connection), so the link to integrations is dropped (this table is new, nothing else uses it).
alter table public.drive_folder_sizes drop constraint if exists drive_folder_sizes_integration_id_fkey;
