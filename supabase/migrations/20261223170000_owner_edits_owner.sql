-- The Owner's row: only support and the Owner may edit it. Until now only support could (the Owner couldn't even fix
-- their own name or phone). A workspace can have several Owners (the Owner team):
--   an Owner may add an Owner, make someone an Owner, and edit an Owner's row while it stays Owner;
--   only support can take the Owner role away; everyone else is refused as before.
create or replace function private.guard_member_level()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  mine int;
  new_level int;
  old_level int;
  flat boolean;
  -- the Owner editing an Owner row without changing its role
  owner_keeps boolean;
  -- the Owner giving the Owner role (a new Owner, or someone made Owner)
  owner_gives boolean;
begin
  if (select auth.uid()) is null or private.is_platform_owner() then
    return coalesce(new, old);
  end if;
  mine := coalesce(private.my_level(coalesce(new.tenant_id, old.tenant_id)), 2147483647);
  flat := private.flat_levels(coalesce(new.tenant_id, old.tenant_id));
  owner_keeps := tg_op = 'UPDATE' and mine = 1 and new.role_id is not distinct from old.role_id;
  owner_gives := false;

  if tg_op in ('INSERT', 'UPDATE') then
    select level into new_level from public.roles where id = new.role_id;
    owner_gives := mine = 1 and new_level = 1;
    if flat then
      if new_level <= 1 and mine >= 1 and not owner_gives and (tg_op = 'INSERT' or new.role_id is distinct from old.role_id) then raise exception 'Only the Owner can be Owner'; end if;
    elsif new_level < mine or (new_level <= 1 and mine >= 1 and not owner_keeps and not owner_gives) then raise exception 'You can only give roles at or below your own level'; end if;
    if new.reports_to = new.id then raise exception 'A person cannot report to themselves'; end if;
    if new.reports_to is not null and not exists (
      select 1 from public.tenant_members where id = new.reports_to and tenant_id = new.tenant_id) then
      raise exception 'Reports to must be someone in this workspace';
    end if;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    select level into old_level from public.roles where id = old.role_id;
    if flat then
      if old_level <= 1 and mine >= 1 and not owner_keeps then raise exception 'The Owner can''t be changed'; end if;
    else
      if old_level < mine or (old_level <= 1 and mine >= 1 and not owner_keeps) then raise exception 'You can only change people at or below your own level'; end if;
      if old.user_id = (select auth.uid()) and mine > 1 and (tg_op = 'DELETE' or new.role_id is distinct from old.role_id) then
        raise exception 'You cannot change your own role';
      end if;
    end if;
  end if;
  return coalesce(new, old);
end;
$function$;
