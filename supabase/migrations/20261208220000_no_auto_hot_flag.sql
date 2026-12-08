-- "First call → Hot": a New lead turns Hot by itself when a follow-up is marked done or a meeting is booked.
-- A workspace can turn this rule off with the flag 'no-auto-hot' in tenants.extra_pages (Pride: the caller picks the
-- category on the first call — whatever it is — and it is saved as a Manual change). Every other workspace keeps it.
-- The flag is set for Pride at deploy:
--   update public.tenants set extra_pages = array_append(coalesce(extra_pages, '{}'), 'no-auto-hot')
--    where tenant_key = 'tk_3b5f3ad2624841a6' and not ('no-auto-hot' = any(coalesce(extra_pages, '{}')));
create or replace function private.lead_hot_on_contact()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare lid uuid; t uuid;
begin
  if tg_table_name = 'follow_ups' then
    if new.status <> 'done' or (tg_op = 'UPDATE' and old.status = 'done') then return new; end if;
  end if;
  lid := new.lead_id;
  if lid is null then return new; end if;
  -- this workspace has the rule off
  if exists (select 1 from public.tenants x where x.id = new.tenant_id and 'no-auto-hot' = any(coalesce(x.extra_pages, '{}'))) then return new; end if;
  update public.leads set temperature = 'hot' where id = lid and temperature = 'new' returning tenant_id into t;
  if t is not null then
    insert into public.lead_activities (tenant_id, lead_id, kind, note)
    values (t, lid, 'temperature', case when tg_table_name = 'meetings' then 'Hot (meeting scheduled)' else 'Hot (first call)' end);
  end if;
  return new;
end $function$;
