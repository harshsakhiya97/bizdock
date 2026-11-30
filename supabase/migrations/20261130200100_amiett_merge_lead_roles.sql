-- Run together with the app release that shows leads per person (else the old app would give lead KRAs to everyone).
-- Dr. Amiett Kumar: merge Coach Lead → Coach, Video Editing Lead → Video Editor, Social Media Lead → Social Media Executive
do $$
declare
  v_tenant uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e';
  pair text[];
  l record;
  m record;
  m_set uuid;
  l_set uuid;
begin
  foreach pair slice 1 in array array[['Coach Lead','Coach'],['Video Editing Lead','Video Editor'],['Social Media Lead','Social Media Executive']] loop
    select * into l from public.roles where tenant_id = v_tenant and name = pair[1] and merged_into is null;
    select * into m from public.roles where tenant_id = v_tenant and name = pair[2];
    if l.id is null or m.id is null then continue; end if;

    select id into m_set from public.kra_sets where tenant_id = v_tenant and designation = m.name and status = 'active' order by version desc limit 1;
    select id into l_set from public.kra_sets where tenant_id = v_tenant and designation = l.name and status = 'active' order by version desc limit 1;
    -- the lead's KRAs move into the role's list, marked For lead (same ids: tasks keep their KRA)
    if l_set is not null and m_set is not null then
      update public.kras set kra_set_id = m_set, for_lead = true, sort_order = sort_order + 100 where kra_set_id = l_set;
    end if;
    update public.kra_sets set status = 'retired', note = coalesce(note || ' · ', '') || 'Merged into ' || m.name where tenant_id = v_tenant and designation = l.name;

    -- its people: same role as their team, ticked as lead
    update public.tenant_members set role_id = m.id, designation = m.name, is_team_lead = true where tenant_id = v_tenant and role_id = l.id;
    -- roles under the lead role now sit under the merged role; the merged role takes the lead role's place
    update public.roles set parent_role_id = m.id where tenant_id = v_tenant and parent_role_id = l.id and id <> m.id;
    update public.roles set parent_role_id = case when m.parent_role_id = l.id then l.parent_role_id else m.parent_role_id end where id = m.id;
    update public.roles set merged_into = m.id, parent_role_id = null where id = l.id;
  end loop;
end $$;
