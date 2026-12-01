-- Workspaces with the 'flat-levels' flag (Dr. Amiett Kumar): anyone given the access can manage every team and person,
-- whatever their own level. The Owner role and Owner people stay protected. Other workspaces are unchanged.
create or replace function private.flat_levels(t uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select coalesce((select 'flat-levels' = any(extra_pages) from public.tenants where id = t), false)
$$;

create or replace function private.guard_role_level()
 returns trigger language plpgsql security definer set search_path to '' as $function$
declare
  mine int;
begin
  if (select auth.uid()) is null or private.is_platform_owner() then
    return coalesce(new, old);
  end if;
  if private.flat_levels(coalesce(new.tenant_id, old.tenant_id)) then
    if tg_op in ('UPDATE', 'DELETE') and old.level <= 1 then raise exception 'The Owner role cannot be changed'; end if;
    if tg_op in ('INSERT', 'UPDATE') and new.level < 2 then raise exception 'Only the Owner role can be level 1'; end if;
    if tg_op = 'DELETE' and exists (select 1 from public.tenant_members where role_id = old.id) then
      raise exception 'This team still has people. Move them to another team first.';
    end if;
    return coalesce(new, old);
  end if;
  mine := coalesce(private.my_level(coalesce(new.tenant_id, old.tenant_id)), 2147483647);

  if tg_op = 'INSERT' then
    if new.level < 3 then raise exception 'New roles start from level 3'; end if;
    if new.level <= mine then raise exception 'You can only create roles below your own level'; end if;
  elsif tg_op = 'UPDATE' then
    if old.level <= 1 then raise exception 'The Owner role cannot be changed'; end if;
    if old.level <= mine or new.level <= mine then
      raise exception 'You can only change roles below your own level';
    end if;
    if new.level < 2 then raise exception 'Only the Owner role can be level 1'; end if;
  elsif tg_op = 'DELETE' then
    if old.level <= 1 then raise exception 'The Owner role cannot be deleted'; end if;
    if old.level <= mine then raise exception 'You can only delete roles below your own level'; end if;
    if exists (select 1 from public.tenant_members where role_id = old.id) then
      raise exception 'This role still has people. Give them another role first.';
    end if;
  end if;
  return coalesce(new, old);
end;
$function$;

create or replace function private.guard_member_level()
 returns trigger language plpgsql security definer set search_path to '' as $function$
declare
  mine int;
  new_level int;
  old_level int;
  flat boolean;
begin
  if (select auth.uid()) is null or private.is_platform_owner() then
    return coalesce(new, old);
  end if;
  mine := coalesce(private.my_level(coalesce(new.tenant_id, old.tenant_id)), 2147483647);
  flat := private.flat_levels(coalesce(new.tenant_id, old.tenant_id));

  if tg_op in ('INSERT', 'UPDATE') then
    select level into new_level from public.roles where id = new.role_id;
    if flat then
      if new_level <= 1 and mine >= 1 and (tg_op = 'INSERT' or new.role_id is distinct from old.role_id) then raise exception 'Only the Owner can be Owner'; end if;
    elsif new_level < mine or (new_level <= 1 and mine >= 1) then raise exception 'You can only give roles at or below your own level'; end if;
    if new.reports_to = new.id then raise exception 'A person cannot report to themselves'; end if;
    if new.reports_to is not null and not exists (
      select 1 from public.tenant_members where id = new.reports_to and tenant_id = new.tenant_id) then
      raise exception 'Reports to must be someone in this workspace';
    end if;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    select level into old_level from public.roles where id = old.role_id;
    if flat then
      if old_level <= 1 and mine >= 1 then raise exception 'The Owner can''t be changed'; end if;
    else
      if old_level < mine or (old_level <= 1 and mine >= 1) then raise exception 'You can only change people at or below your own level'; end if;
      if old.user_id = (select auth.uid()) and mine > 1 and (tg_op = 'DELETE' or new.role_id is distinct from old.role_id) then
        raise exception 'You cannot change your own role';
      end if;
    end if;
  end if;
  return coalesce(new, old);
end;
$function$;

update public.tenants set extra_pages = array_append(extra_pages, 'flat-levels')
 where id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('flat-levels' = any(extra_pages));
