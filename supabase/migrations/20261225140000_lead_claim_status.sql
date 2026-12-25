-- Parikshit (workspace flag 'lead-claim'): leads (and customers) belong to whoever works them first.
--  * a lead with no owner is Unassigned; the first team member who adds a follow-up on it, or calls it (Callyzer call
--    matched to the lead, the caller found by member or by phone), becomes its owner. It stays theirs (only someone
--    who can assign leads changes it).
--  * who sees which: a member: Unassigned + their own; a Team Lead: Unassigned + their team's (and their own);
--    Owner / Support / roles with "all": everyone. Done by the two helpers every lead list already uses:
--    lead_scope ("own" counts as "team") and my_team_ids (plus the members of the teams one leads).
-- Lead Status: one list for all businesses (Masters → Lead statuses); a lead without one counts as the first (Inquiry).

-- ---------------- the flag ----------------
create or replace function private.lead_claim_on(t uuid)
returns boolean language plpgsql stable security definer set search_path to '' as $$
declare k text := private.memo_k('lc|' || coalesce(t::text, '-')); v text := current_setting(k, true); r boolean;
begin
  if v in ('1', '0') then return v = '1'; end if;
  r := coalesce((select 'lead-claim' = any (coalesce(extra_pages, '{}')) from public.tenants where id = t), false);
  perform set_config(k, case when r then '1' else '0' end, true);
  return r;
end $$;

-- ---------------- lead scope: "own" works as "team" (Unassigned + the people one answers for) ----------------
create or replace function private.lead_scope(t uuid)
returns text language plpgsql stable security definer set search_path to '' as $$
declare
  k text := private.memo_k('ls|' || coalesce((select auth.uid())::text, '-') || '|' || coalesce(t::text, '-'));
  v text := current_setting(k, true);
  r text;
begin
  if v is not null and v <> '' then return nullif(v, '~'); end if;
  r := case
    when private.is_platform_owner() then 'all'
    else (
      select case
        when ro.is_system or ro.level <= 1 then 'all'
        else coalesce(coalesce(m.permissions, ro.permissions) -> 'scope' ->> 'leads', 'none')
      end
      from public.tenant_members m join public.roles ro on ro.id = m.role_id
      where m.tenant_id = t and m.user_id = (select auth.uid()) and m.status = 'active'
    )
  end;
  if r = 'own' and private.lead_claim_on(t) then r := 'team'; end if;
  perform set_config(k, coalesce(r, '~'), true);
  return r;
end $$;

-- ---------------- my team: + the members of the teams I lead (flag) ----------------
create or replace function private.my_team_ids(t uuid)
returns uuid[] language plpgsql stable security definer set search_path to '' as $$
declare
  k text := private.memo_k('mt|' || coalesce((select auth.uid())::text, '-') || '|' || coalesce(t::text, '-'));
  v text := current_setting(k, true);
  r uuid[];
  me uuid;
begin
  if v is not null and v <> '' then return v::uuid[]; end if;
  with recursive tree as (
    select id from public.tenant_members where tenant_id = t and user_id = (select auth.uid())
    union
    select m.id from public.tenant_members m join tree on m.reports_to = tree.id
  )
  select coalesce(array_agg(id), '{}') into r from tree;
  if private.lead_claim_on(t) then
    select id into me from public.tenant_members where tenant_id = t and user_id = (select auth.uid()) and status = 'active' limit 1;
    if me is not null then
      select coalesce(array_agg(distinct x), '{}') into r from (
        select unnest(r) x
        union
        -- the teams I lead (by the team's list, or by its role when I'm its role's Team Lead): their members
        select wm.member_id from public.work_teams wt join public.work_team_members wm on wm.team_id = wt.id and wm.retired_at is null
         where wt.tenant_id = t and (
           exists (select 1 from public.work_team_members l where l.team_id = wt.id and l.member_id = me and l.is_lead and l.retired_at is null)
           or exists (select 1 from public.tenant_members tm where tm.id = me and tm.is_team_lead and wt.role_id is not null and tm.role_id = wt.role_id))
        union
        select m2.id from public.work_teams wt join public.tenant_members m2 on m2.tenant_id = t and m2.status = 'active' and wt.role_id is not null and m2.role_id = wt.role_id
         where wt.tenant_id = t and (
           exists (select 1 from public.work_team_members l where l.team_id = wt.id and l.member_id = me and l.is_lead and l.retired_at is null)
           or exists (select 1 from public.tenant_members tm where tm.id = me and tm.is_team_lead and tm.role_id = wt.role_id))
      ) s;
    end if;
  end if;
  perform set_config(k, r::text, true);
  return r;
end $$;

-- ---------------- claiming: the first follow-up / call makes the lead theirs ----------------
create or replace function private.lead_claim(p_lead uuid, p_member uuid)
returns void language sql security definer set search_path to '' as $$
  update public.leads l set owner_id = p_member
   where l.id = p_lead and l.owner_id is null and p_member is not null and private.lead_claim_on(l.tenant_id)
     and exists (select 1 from public.tenant_members m where m.id = p_member and m.tenant_id = l.tenant_id and m.status = 'active')
$$;

create or replace function private.lead_claim_on_follow_up()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.lead_id is not null and private.lead_claim_on(new.tenant_id) then
    perform private.lead_claim(new.lead_id, coalesce(new.created_by, new.assigned_to));
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists follow_ups_lead_claim on public.follow_ups;
create trigger follow_ups_lead_claim after insert on public.follow_ups for each row execute function private.lead_claim_on_follow_up();

create or replace function private.lead_claim_on_call()
returns trigger language plpgsql security definer set search_path to '' as $$
declare who uuid := new.member_id; p10 text;
begin
  if new.lead_id is null or not private.lead_claim_on(new.tenant_id) then return new; end if;
  if who is null then
    -- the caller by their phone (Callyzer's employee number)
    p10 := right(regexp_replace(coalesce(new.agent_phone, ''), '\D', '', 'g'), 10);
    if length(p10) = 10 then
      select m.id into who from public.tenant_members m join public.profiles pr on pr.id = m.user_id
       where m.tenant_id = new.tenant_id and m.status = 'active' and right(regexp_replace(coalesce(pr.phone, ''), '\D', '', 'g'), 10) = p10
       limit 1;
    end if;
  end if;
  if who is not null then perform private.lead_claim(new.lead_id, who); end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists calls_lead_claim on public.calls;
create trigger calls_lead_claim after insert on public.calls for each row execute function private.lead_claim_on_call();

-- ---------------- Lead Status ----------------
create table if not exists public.lead_statuses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  color text not null default '#64748b',
  is_active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);
alter table public.lead_statuses enable row level security;
drop policy if exists "lead_statuses: read" on public.lead_statuses;
create policy "lead_statuses: read" on public.lead_statuses for select to authenticated using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists "lead_statuses: write" on public.lead_statuses;
create policy "lead_statuses: write" on public.lead_statuses for all to authenticated using (private.has_permission(tenant_id, 'masters', 'edit')) with check (private.has_permission(tenant_id, 'masters', 'edit'));

alter table public.leads add column if not exists lead_status_id uuid references public.lead_statuses(id) on delete set null;
create index if not exists leads_tenant_lead_status on public.leads (tenant_id, lead_status_id);

-- Parikshit's list
insert into public.lead_statuses (tenant_id, name, color, sort_order)
select '6d760abd-7ccd-49f3-8a02-1ee712d7983b', x.name, x.color, x.o from (values
  ('Inquiry', '#64748b', 1), ('Explained', '#0ea5e9', 2), ('Proposal', '#6366f1', 3), ('Budget Issue', '#f59e0b', 4),
  ('Booking', '#8b5cf6', 5), ('EMI', '#14b8a6', 6), ('Won', '#16a34a', 7), ('Lost', '#dc2626', 8), ('Future Reference', '#a16207', 9)
) x(name, color, o)
on conflict (tenant_id, name) do nothing;

-- ---------------- leads list: Lead Status filter + the status on each row ----------------
-- (one more argument, p_statuses, at the end with a default: every client's call works as before)
do $$
declare
  old_sig text := 'public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[])';
  def text;
begin
  if to_regprocedure(old_sig) is null then return; end if;
  def := pg_get_functiondef(old_sig::regprocedure);
  if position('p_statuses' in def) > 0 then return; end if;
  def := replace(def, 'p_tags text[] DEFAULT NULL::text[])', 'p_tags text[] DEFAULT NULL::text[], p_statuses uuid[] DEFAULT NULL::uuid[])');
  def := replace(def, '  res jsonb;', '  res jsonb;' || chr(10) || '  v_first_status uuid := (select s.id from public.lead_statuses s where s.tenant_id = p_tenant and s.is_active order by s.sort_order, s.name limit 1);');
  def := replace(def, '       and (coalesce(cardinality(p_temps), 0) = 0',
                      '       and (coalesce(cardinality(p_statuses), 0) = 0 or coalesce(b.lead_status_id, v_first_status) = any (p_statuses))' || chr(10) || '       and (coalesce(cardinality(p_temps), 0) = 0');
  def := replace(def, '''stage_id'', p.stage_id,', '''stage_id'', p.stage_id, ''lead_status_id'', p.lead_status_id,');
  if position('p_statuses uuid[]' in def) = 0 or position('v_first_status' in def) = 0 or position('''lead_status_id''' in def) = 0 then
    raise exception 'leads_page_tagged: text not found';
  end if;
  execute 'drop function ' || old_sig;
  execute def;
  execute 'grant execute on function public.leads_page_tagged(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[],text,integer,text[],uuid[]) to authenticated';
end $$;
