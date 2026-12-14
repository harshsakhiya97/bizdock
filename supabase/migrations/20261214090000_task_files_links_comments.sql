-- Tasks (Dr. Amiett Kumar's feedback, 14 Dec 2026): an "In process" status, and any number of files, links (title + link)
-- and comments on a task. Only adds: the old proof columns stay and are shown in the new lists.

alter table public.work_tasks drop constraint work_tasks_status_check;
alter table public.work_tasks add constraint work_tasks_status_check
  check (status = any (array['open', 'in_progress', 'submitted', 'verified', 'sent_back']));

create table if not exists public.work_task_files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  task_id uuid not null references public.work_tasks(id) on delete cascade,
  path text not null,
  name text not null,
  size bigint,
  added_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists work_task_files_task on public.work_task_files (task_id);

create table if not exists public.work_task_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  task_id uuid not null references public.work_tasks(id) on delete cascade,
  title text,
  url text not null,
  added_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists work_task_links_task on public.work_task_links (task_id);

create table if not exists public.work_task_comments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  task_id uuid not null references public.work_tasks(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 4000),
  author uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists work_task_comments_task on public.work_task_comments (task_id, created_at);

alter table public.work_task_files enable row level security;
alter table public.work_task_links enable row level security;
alter table public.work_task_comments enable row level security;
create policy "work_task_files: read" on public.work_task_files for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "work_task_files: write" on public.work_task_files for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "work_task_links: read" on public.work_task_links for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "work_task_links: write" on public.work_task_links for all using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "work_task_comments: read" on public.work_task_comments for select using (private.is_member(tenant_id) or private.is_platform_owner());
create policy "work_task_comments: write" on public.work_task_comments for insert with check (private.is_member(tenant_id));
grant select, insert, update, delete on public.work_task_files, public.work_task_links to authenticated;
grant select, insert on public.work_task_comments to authenticated;

-- the daily task summary: "In process" tasks are still pending
create or replace function private.task_summary_parts(p_member uuid, p_day date, out done_n integer, out done_txt text, out pend_n integer, out pend_txt text)
returns record language sql stable security definer set search_path to '' as $function$
  with d as (
    select row_number() over (order by t.submitted_at) n, t.title from public.work_tasks t
     where t.assigned_to = p_member and t.status in ('verified', 'submitted')
       and (t.submitted_at at time zone 'Asia/Kolkata')::date = p_day
  ), p as (
    select row_number() over (order by t.due_on, t.created_at) n, t.title, t.due_on from public.work_tasks t
     where t.assigned_to = p_member and t.status in ('open', 'in_progress', 'sent_back') and t.due_on <= p_day
  )
  select (select count(*)::int from d),
         coalesce(left((select string_agg(n || '. ' || regexp_replace(title, '\s+', ' ', 'g'), ' · ' order by n) from d), 900), 'None'),
         (select count(*)::int from p),
         coalesce(left((select string_agg(n || '. ' || regexp_replace(title, '\s+', ' ', 'g') || case when due_on < p_day then ' (overdue)' else '' end, ' · ' order by n) from p), 900), 'None')
$function$;

-- Tasks / KRA pages: every active team member's name, role and team-lead flag for anyone in the workspace
-- (a team lead without Team access could only read their own row, so their team's people were missing)
create or replace function public.work_directory(p_tenant uuid)
returns table (id uuid, user_id uuid, role_id uuid, status text, is_support boolean, is_team_lead boolean, designation text, department text, created_at timestamptz, name text)
language sql stable security definer set search_path to '' as $$
  select m.id, m.user_id, m.role_id, m.status, m.is_support, coalesce(m.is_team_lead, false), m.designation, m.department, m.created_at,
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), 'Team member')
    from public.tenant_members m
    left join public.profiles p on p.id = m.user_id
   where m.tenant_id = p_tenant and m.status = 'active'
     and (private.is_member(p_tenant) or private.is_platform_owner())
   order by m.created_at
$$;
revoke all on function public.work_directory(uuid) from public, anon;
grant execute on function public.work_directory(uuid) to authenticated;

-- Team Members → Delete: the person is taken off (login off, out of their teams); their row, tasks and history stay
alter table public.tenant_members add column if not exists removed_at timestamptz;
alter table public.tenant_members add column if not exists removed_by uuid references public.tenant_members(id) on delete set null;

-- Access per business (Dr. Amiett Kumar: Manifest Anything / Personal Branding): { business_id: permissions }.
-- roles.permissions stays the database's check (all businesses together); the app uses the picked business's own set.
alter table public.roles add column if not exists biz_permissions jsonb;

-- Tasks / KRA / Team Members: also which businesses each person works in (all, or the listed ones)
drop function if exists public.work_directory(uuid);
create function public.work_directory(p_tenant uuid)
returns table (id uuid, user_id uuid, role_id uuid, status text, is_support boolean, is_team_lead boolean, designation text, department text, created_at timestamptz, name text,
               all_businesses boolean, business_ids uuid[], reports_to uuid, joined_on date)
language sql stable security definer set search_path to '' as $$
  select m.id, m.user_id, m.role_id, m.status, m.is_support, coalesce(m.is_team_lead, false), m.designation, m.department, m.created_at,
         coalesce(nullif(p.full_name, ''), split_part(p.email, '@', 1), 'Team member'),
         m.all_businesses, coalesce((select array_agg(mb.business_id) from public.member_businesses mb where mb.member_id = m.id), '{}'), m.reports_to, m.joined_on
    from public.tenant_members m
    left join public.profiles p on p.id = m.user_id
   where m.tenant_id = p_tenant and m.status = 'active'
     and (private.is_member(p_tenant) or private.is_platform_owner())
   order by m.created_at
$$;
revoke all on function public.work_directory(uuid) from public, anon;
grant execute on function public.work_directory(uuid) to authenticated;
