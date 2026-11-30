-- A role is its team: one name ("Finance & Accounts"), its people are the team, its lead leads it and the roles under it.
alter table public.work_teams add column if not exists role_id uuid references public.roles(id) on delete set null;

-- Dr. Amiett Kumar: roles take their team's name and are linked to it (nothing deleted)
do $$
declare
  v_tenant uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e';
  pair text[];
  r record;
  t uuid;
begin
  -- the organisation chart as it is drawn today (worked out from who reports to whom), stored
  update public.roles x set parent_role_id = v.parent
    from (select r.id, (select b.role_id from public.tenant_members m join public.tenant_members b on b.id = m.reports_to
                         where m.role_id = r.id and b.role_id <> r.id group by b.role_id order by count(*) desc limit 1) parent
            from public.roles r where r.tenant_id = v_tenant and r.merged_into is null and r.parent_role_id is null and r.level >= 2) v
   where x.id = v.id and v.parent is not null;

  foreach pair slice 1 in array array[
    ['Admin / HR','Administration / HR'], ['PR / Collaboration','PR / Collaboration'], ['Accountant','Finance & Accounts'],
    ['Coach','Coaches'], ['Customer Support Executive','Customer Support'], ['DOP','DOP'], ['IT Executive','IT'],
    ['Quality Auditor','Quality Audit'], ['Sales Executive','Sales / Lead Conversion'], ['Social Media Executive','Social Media'],
    ['Video Editor','Video Editing']] loop
    select * into r from public.roles where tenant_id = v_tenant and name = pair[1] and merged_into is null;
    if r.id is null then continue; end if;
    select id into t from public.work_teams where tenant_id = v_tenant and name = pair[2];
    if t is null then
      insert into public.work_teams (tenant_id, name, sort_order, role_id) values (v_tenant, pair[2], 99, r.id) returning id into t;
    else
      update public.work_teams set role_id = r.id where id = t;
    end if;
    if pair[1] <> pair[2] then
      update public.roles set name = pair[2] where id = r.id;
      update public.kra_sets set designation = pair[2], role_id = r.id where tenant_id = v_tenant and designation = pair[1];
      update public.tenant_members set designation = pair[2] where tenant_id = v_tenant and role_id = r.id;
    end if;
  end loop;

  -- a lead role's people become leads (Is lead), like everyone else
  update public.tenant_members m set is_team_lead = true from public.roles r
   where r.id = m.role_id and r.tenant_id = v_tenant and r.is_lead and r.merged_into is null;
  update public.roles set is_lead = false where tenant_id = v_tenant and is_lead and merged_into is null;
end $$;
