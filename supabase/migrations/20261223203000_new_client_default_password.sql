-- Every new client starts with the standard default password for new logins (it can be changed per client:
-- Access Control → Default password). New members are asked to set their own after the first login.
-- Existing clients are not touched.
create or replace function private.seed_new_tenant_settings()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  insert into public.tenant_settings (tenant_id, default_password)
  values (new.id, '12345678')
  on conflict (tenant_id) do nothing;
  return new;
end;
$function$;

revoke all on function private.seed_new_tenant_settings() from public, anon, authenticated;

create or replace trigger tenants_seed_settings
  after insert on public.tenants
  for each row execute function private.seed_new_tenant_settings();
