-- Video Editing: the editors follow the Video Editing team (Team Members → Teams); there is no Editors tab.
-- Every member of the team who isn't one of its leads is an editor; someone who leaves the team stops being one
-- (their videos and points stay). A lead is an editor only when set so before (e.g. Shivani). Add-only.
create or replace function private.ve_sync_editors(t uuid)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not exists (select 1 from public.ve_settings where tenant_id = t and team_id is not null) then return; end if;
  insert into public.ve_editors (tenant_id, member_id, active)
  select t, m.id, true from public.tenant_members m
  where m.tenant_id = t and m.status = 'active' and private.ve_in_team(t, m.id) and not private.ve_is_lead(t, m.id)
  on conflict (tenant_id, member_id) do update set active = true, updated_at = now() where not public.ve_editors.active;
  update public.ve_editors e set active = false, updated_at = now()
  where e.tenant_id = t and e.active
    and not exists (select 1 from public.tenant_members m where m.id = e.member_id and m.status = 'active' and private.ve_in_team(t, m.id));
end $$;

-- the app calls it when the Video Editing pages open
create or replace function public.ve_sync_editors(p_tenant uuid)
returns void language plpgsql security definer set search_path to '' as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  perform private.ve_sync_editors(p_tenant);
end $$;
revoke all on function public.ve_sync_editors(uuid) from public, anon;
grant execute on function public.ve_sync_editors(uuid) to authenticated;

-- and the reminders, before each review
create or replace function private.ve_reminders_tick()
returns void language plpgsql security definer set search_path to '' as $$
declare
  d date := (now() at time zone 'Asia/Kolkata')::date;
  t uuid;
  st date;
  m0 date := date_trunc('month', d)::date;
begin
  for t, st in select s.tenant_id, s.started_on from public.ve_settings s join public.tenants x on x.id = s.tenant_id where s.team_id is not null and s.started_on is not null loop
    perform private.ve_sync_editors(t);
    if extract(isodow from d) = 6 and d - 5 >= st then perform private.ve_review(t, 'weekly', d - 5, d - 1); end if;
    if extract(day from d) = 16 and m0 >= st then perform private.ve_review(t, 'mid_month', m0, m0 + 14); end if;
    if (d + 1) = date_trunc('month', d + 1)::date and m0 >= st then perform private.ve_review(t, 'monthly', m0, d); end if;
  end loop;
end $$;

-- a point-table row can be edited (Settings → the pencil on a row) when the change applies from that table's own date;
-- from another date a new version is added instead. Videos already done keep the points they got.
create policy "ve_slabs: change" on public.ve_slabs for update using (private.ve_lead(tenant_id)) with check (private.ve_lead(tenant_id));
grant update on public.ve_slabs to authenticated;
