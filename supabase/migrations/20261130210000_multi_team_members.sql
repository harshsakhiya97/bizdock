-- A person can be in several teams: member in one, lead in another (work_team_members.is_lead, per team).
-- They get every team's KRAs (lead / member ones) and the access of all their teams merged.
-- A team taken off a person is kept with retired_at (nothing deleted).
alter table public.work_team_members add column if not exists retired_at timestamptz;
-- a team can have more than one lead
drop index if exists public.work_team_one_lead;

-- two access sets merged: any action either allows; the wider scope (all > team > own > none); view-only only if both are
create or replace function private.merge_perms(a jsonb, b jsonb)
returns jsonb language plpgsql immutable set search_path to '' as $$
declare
  out jsonb := coalesce(a, '{}'::jsonb);
  k text; v jsonb; k2 text; v2 jsonb;
  rank constant jsonb := '{"none":0,"own":1,"team":2,"all":3}';
  vo boolean := coalesce((a -> 'mode' ->> 'view_only')::boolean, false) and coalesce((b -> 'mode' ->> 'view_only')::boolean, false);
begin
  for k, v in select * from jsonb_each(coalesce(b, '{}'::jsonb)) loop
    if k = 'mode' or jsonb_typeof(v) <> 'object' then continue; end if;
    if not out ? k or jsonb_typeof(out -> k) <> 'object' then
      out := jsonb_set(out, array[k], v);
      continue;
    end if;
    for k2, v2 in select * from jsonb_each(v) loop
      if k = 'scope' then
        if coalesce((rank ->> (v2 #>> '{}'))::int, 0) > coalesce((rank ->> (out -> k ->> k2))::int, 0) then
          out := jsonb_set(out, array[k, k2], v2);
        end if;
      elsif coalesce((v2 #>> '{}')::boolean, false) then
        out := jsonb_set(out, array[k, k2], 'true'::jsonb);
      end if;
    end loop;
  end loop;
  out := out - 'mode';
  if vo then out := out || '{"mode": {"view_only": true}}'::jsonb; end if;
  return out;
end $$;

-- a person in more than one team: their access = all their teams' access merged (kept on the person, marked _merged);
-- back to one team: the team's own access again. A person's hand-set access (no _merged) is never touched.
create or replace function public.sync_team_access(p_tenant uuid)
returns int language plpgsql security definer set search_path to '' as $$
declare
  m record; p jsonb; n int := 0; roles_ uuid[];
begin
  if not (private.is_platform_owner() or private.is_member(p_tenant)) then return 0; end if;
  for m in select tm.id, tm.role_id, tm.permissions from public.tenant_members tm where tm.tenant_id = p_tenant and not tm.is_support loop
    select array_agg(distinct x) into roles_ from (
      select m.role_id x
      union select t.role_id from public.work_team_members l join public.work_teams t on t.id = l.team_id
       where l.member_id = m.id and l.retired_at is null and t.role_id is not null) s;
    if coalesce(array_length(roles_, 1), 0) > 1 then
      p := (select ro.permissions from public.roles ro where ro.id = roles_[1]);
      for i in 2 .. array_length(roles_, 1) loop
        p := private.merge_perms(p, (select ro.permissions from public.roles ro where ro.id = roles_[i]));
      end loop;
      p := p || '{"_merged": true}'::jsonb;
      if m.permissions is null or m.permissions ? '_merged' then
        update public.tenant_members set permissions = p where id = m.id and permissions is distinct from p;
        n := n + 1;
      end if;
    elsif m.permissions ? '_merged' then
      update public.tenant_members set permissions = null where id = m.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
grant execute on function public.sync_team_access(uuid) to authenticated;

-- Dr. Amiett Kumar: each person is in their own team (lead as ticked); older team ticks are retired
do $$
declare v_tenant uuid := 'a9bcb05d-64c1-4037-8812-e659303ae35e';
begin
  update public.work_team_members l set retired_at = now()
   where l.tenant_id = v_tenant and l.retired_at is null
     and not exists (select 1 from public.tenant_members m join public.work_teams t on t.role_id = m.role_id
                      where m.id = l.member_id and t.id = l.team_id);
  insert into public.work_team_members (tenant_id, team_id, member_id, is_lead)
  select v_tenant, t.id, m.id, m.is_team_lead from public.tenant_members m join public.work_teams t on t.role_id = m.role_id
   where m.tenant_id = v_tenant
  on conflict (team_id, member_id) do update set is_lead = excluded.is_lead, retired_at = null;
end $$;
