-- Dr. Amiett Kumar: no automatic KRA tasks. The new app no longer makes them, but the live app (until it's deployed)
-- still makes a day's KRA tasks when someone opens My Day / Tasks. Workspaces with the 'no-auto-kra-tasks' flag
-- skip those rows (a KRA task with no "given by"); tasks people give (KRA as their category) are untouched.
-- Only adds (a flag, a trigger).
create or replace function private.skip_auto_kra_task() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if new.kind = 'kra' and new.assigned_by is null
     and exists (select 1 from public.tenants t where t.id = new.tenant_id and 'no-auto-kra-tasks' = any (coalesce(t.extra_pages, '{}'))) then
    return null;
  end if;
  return new;
end $$;
create trigger work_tasks_skip_auto_kra before insert on public.work_tasks
  for each row execute function private.skip_auto_kra_task();

update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'no-auto-kra-tasks')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('no-auto-kra-tasks' = any (coalesce(extra_pages, '{}')));
