-- Auto category: the On / Off switch on the page (Masters → Follow-up outcomes → Auto category).
-- Adds a function only. The hourly job is scheduled here; it only moves leads of workspaces whose switch is On
-- (private.auto_category_apply skips the rest), so nothing changes until someone turns the switch on.

create or replace function public.auto_category_set_enabled(p_tenant uuid, p_on boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.has_permission(p_tenant, 'masters', 'edit') then raise exception 'Your role can’t switch auto category on or off.'; end if;
  if p_on and not exists (select 1 from public.auto_category_rules where tenant_id = p_tenant
      and (hot_to_warm_hours is not null or warm_to_cold_hours is not null or cold_to_ni_days is not null)) then
    raise exception 'Save at least one time before switching auto category on.';
  end if;
  insert into public.auto_category_rules (tenant_id, enabled, updated_at, updated_by)
  values (p_tenant, p_on, now(), private.my_member_id(p_tenant))
  on conflict (tenant_id) do update set enabled = excluded.enabled, updated_at = now(), updated_by = excluded.updated_by;
end $$;
revoke all on function public.auto_category_set_enabled(uuid, boolean) from public, anon;
grant execute on function public.auto_category_set_enabled(uuid, boolean) to authenticated;

-- the hourly job (at minute 7); does nothing for a workspace whose switch is Off
do $$ begin
  if not exists (select 1 from cron.job where jobname = 'auto-category') then
    perform cron.schedule('auto-category', '7 * * * *', 'select private.auto_category_apply()');
  end if;
end $$;
