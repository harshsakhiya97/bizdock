-- Drive folders made once: several copy runs at the same time each made the same folder (BizDock Drive: client, Zoom,
-- Callyzer Recording … twice). Now the first run claims the folder's path (a 'pending:<time>' row) and makes it; the
-- others wait for its id. A claim older than 3 minutes (a run that died) is taken over. Add-only.
-- Also: Amiett's management reports refresh every 10 minutes (was every minute), a run skipped while one is still going.
create or replace function public.drive_folder_claim(p_tenant uuid, p_path text, p_stale text default null)
returns text language plpgsql security definer set search_path to '' as $$
declare
  cur text;
  now_s bigint := extract(epoch from now())::bigint;
begin
  insert into public.drive_folders (tenant_id, path, folder_id) values (p_tenant, p_path, 'pending:' || now_s)
  on conflict do nothing;
  if found then return 'create'; end if;
  select folder_id into cur from public.drive_folders where tenant_id = p_tenant and path = p_path for update;
  if cur like 'pending:%' then
    if split_part(cur, ':', 2)::bigint < now_s - 180 then
      update public.drive_folders set folder_id = 'pending:' || now_s where tenant_id = p_tenant and path = p_path;
      return 'create';
    end if;
    return 'wait';
  end if;
  if p_stale is not null and cur = p_stale then
    update public.drive_folders set folder_id = 'pending:' || now_s where tenant_id = p_tenant and path = p_path;
    return 'create';
  end if;
  return cur;
end $$;

create or replace function public.bz_tenant_folder_claim(p_tenant uuid, p_stale text default null)
returns text language plpgsql security definer set search_path to '' as $$
declare
  cur text;
  now_s bigint := extract(epoch from now())::bigint;
begin
  insert into public.platform_drive_tenants (tenant_id, folder_id) values (p_tenant, 'pending:' || now_s)
  on conflict do nothing;
  if found then return 'create'; end if;
  select folder_id into cur from public.platform_drive_tenants where tenant_id = p_tenant for update;
  if cur like 'pending:%' then
    if split_part(cur, ':', 2)::bigint < now_s - 180 then
      update public.platform_drive_tenants set folder_id = 'pending:' || now_s where tenant_id = p_tenant;
      return 'create';
    end if;
    return 'wait';
  end if;
  if p_stale is not null and cur = p_stale then
    update public.platform_drive_tenants set folder_id = 'pending:' || now_s where tenant_id = p_tenant;
    return 'create';
  end if;
  return cur;
end $$;

revoke all on function public.drive_folder_claim(uuid, text, text) from public, anon, authenticated;
revoke all on function public.bz_tenant_folder_claim(uuid, text) from public, anon, authenticated;

select cron.alter_job(jobid, schedule := '*/10 * * * *',
  command := $c$set statement_timeout = '10min'; select private.mgmt_report_refresh_due() where pg_try_advisory_xact_lock(hashtext('reports-refresh'))$c$)
from cron.job where jobname = 'reports-refresh';
