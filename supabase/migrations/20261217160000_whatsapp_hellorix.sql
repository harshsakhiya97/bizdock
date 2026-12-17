-- WhatsApp accounts: HelloRix too (https://hellorix.ai/developers/whatsapp-api), next to WATI and Interakt
create or replace function private.integration_check()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  c jsonb;
begin
  select connections -> new.provider into c from public.tenants where id = new.tenant_id;
  if coalesce((c ->> 'allowed')::boolean, false) is not true then
    raise exception 'This connection isn’t enabled for your workspace. Ask BizDock to turn it on.';
  end if;
  if new.provider = 'whatsapp' and coalesce(new.config ->> 'vendor', '') not in ('wati', 'interakt', 'hellorix') then
    raise exception 'This WhatsApp provider isn’t supported yet.';
  end if;
  return new;
end;
$function$;
