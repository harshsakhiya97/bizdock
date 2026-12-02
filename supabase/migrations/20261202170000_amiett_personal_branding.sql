-- Amiett: a second business, "Personal Branding", run like Pride's Paid Podcast (enquiries, meetings, podcast
-- bookings, invoices; no studio). Invoices use the same company (Masters), as Manifest Anything does.
-- Who may open a business can now follow teams: businesses.allowed_roles (roles = teams); empty = everyone.
-- private.sync_business_access keeps each member's all_businesses / member_businesses in line with it (the Owner,
-- the support team and anyone in an allowed team get the business). It runs when a member or their teams change.
-- Only adds; workspaces without allowed_roles are untouched.

alter table public.businesses add column allowed_roles uuid[];

create or replace function private.sync_business_access(p_tenant uuid) returns void
language plpgsql security definer set search_path to '' as $$
declare m record; v_all uuid[]; v_ok uuid[];
begin
  if not exists (select 1 from public.businesses b where b.tenant_id = p_tenant and b.is_active and cardinality(coalesce(b.allowed_roles, '{}')) > 0) then return; end if;
  select coalesce(array_agg(b.id), '{}') into v_all from public.businesses b where b.tenant_id = p_tenant and b.is_active;
  for m in
    select tm.id, tm.is_support, r.level,
           array(select x from (select tm.role_id x
                                union select t.role_id from public.work_team_members l join public.work_teams t on t.id = l.team_id
                                 where l.member_id = tm.id and l.retired_at is null and t.role_id is not null) s) roles_
      from public.tenant_members tm left join public.roles r on r.id = tm.role_id
     where tm.tenant_id = p_tenant
  loop
    select coalesce(array_agg(b.id), '{}') into v_ok from public.businesses b
     where b.tenant_id = p_tenant and b.is_active
       and (cardinality(coalesce(b.allowed_roles, '{}')) = 0 or m.is_support or coalesce(m.level, 99) <= 1 or b.allowed_roles && m.roles_);
    if (select count(*) from unnest(v_all) a where a <> all (v_ok)) = 0 then
      update public.tenant_members set all_businesses = true where id = m.id and not all_businesses;
    else
      update public.tenant_members set all_businesses = false where id = m.id and all_businesses;
      delete from public.member_businesses mb where mb.member_id = m.id and mb.business_id <> all (v_ok);
      insert into public.member_businesses (member_id, business_id, tenant_id)
      select m.id, x, p_tenant from unnest(v_ok) x on conflict do nothing;
    end if;
  end loop;
end $$;

create or replace function private.business_access_on_change() returns trigger
language plpgsql security definer set search_path to '' as $$
declare v_tenant uuid;
begin
  if tg_table_name = 'work_team_members' then
    select t.tenant_id into v_tenant from public.work_teams t where t.id = coalesce(new.team_id, old.team_id);
  else
    v_tenant := coalesce(new.tenant_id, old.tenant_id);
  end if;
  if v_tenant is not null and pg_trigger_depth() < 2 then perform private.sync_business_access(v_tenant); end if;
  return null;
end $$;

create trigger tenant_members_business_access after insert or update of role_id, all_businesses on public.tenant_members
  for each row execute function private.business_access_on_change();
create trigger work_team_members_business_access after insert or update or delete on public.work_team_members
  for each row execute function private.business_access_on_change();
create trigger businesses_access after update of allowed_roles, is_active on public.businesses
  for each row execute function private.business_access_on_change();

-- the business, its menu pages, and who may open it
do $$
declare v_t uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e'; v_ma uuid;
begin
  select id into v_ma from public.businesses where tenant_id = v_t and name = 'Manifest Anything';
  if not exists (select 1 from public.businesses where tenant_id = v_t and name = 'Personal Branding') then
    insert into public.businesses (tenant_id, name, is_active, sort_order, type, company_id, nongst_company_id, has_gst)
    select v_t, 'Personal Branding', true, 2, 'PAID-PODCAST', company_id, nongst_company_id, has_gst from public.businesses where id = v_ma;
  end if;
  update public.businesses set allowed_roles = (select array_agg(id) from public.roles where tenant_id = v_t and name in ('Administration / HR', 'PR / Collaboration'))
   where tenant_id = v_t and name = 'Personal Branding';
  -- its pages (Bookings, Invoices, Payments) were turned off for the one-business workspace
  update public.tenants set hidden_pages = array(select p from unnest(coalesce(hidden_pages, '{}')) p where p not in ('/booking-list', '/billing', '/invoices', '/invoice-payments'))
   where id = v_t;
  perform private.sync_business_access(v_t);
end $$;

-- its funnel: the same stages as Pride's "Paid Podcast" funnel (new leads are added into a funnel stage)
do $$
declare v_t uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e'; v_b uuid; v_f uuid;
begin
  select id into v_b from public.businesses where tenant_id = v_t and name = 'Personal Branding';
  if v_b is null or exists (select 1 from public.funnels where business_id = v_b) then return; end if;
  insert into public.funnels (tenant_id, business_id, name, type, is_active, sort_order, assign_mode)
  values (v_t, v_b, 'Personal Branding', 'vsl', true, 0, 'none') returning id into v_f;
  insert into public.funnel_stages (tenant_id, funnel_id, name, color, kind, note_required, sort_order)
  values (v_t, v_f, 'Opted in', '#64748b', 'open', false, 0), (v_t, v_f, 'Watched video', '#3b82f6', 'open', false, 1),
         (v_t, v_f, 'Call booked', '#8b5cf6', 'open', false, 2), (v_t, v_f, 'Call done', '#0d9488', 'open', false, 3),
         (v_t, v_f, 'Won', '#16a34a', 'won', true, 4), (v_t, v_f, 'Lost', '#dc2626', 'lost', true, 5);
end $$;
