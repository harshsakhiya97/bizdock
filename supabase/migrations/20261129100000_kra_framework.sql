-- KRA framework (first used by the Amiett Kumar workspace; other workspaces don't see it until the pages are turned on).
-- Teams (departments) with a lead, KRA sets per designation with versions, KRA tasks + add-on tasks with proof,
-- monthly scorecards (rating 1–10 × weight) and approval requests. Additive only.

-- ---------- teams ----------
create table if not exists public.work_teams (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  has_affiliates boolean not null default false,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, name)
);
create table if not exists public.work_team_members (
  team_id uuid not null references public.work_teams(id) on delete cascade,
  member_id uuid not null references public.tenant_members(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  is_lead boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (team_id, member_id)
);
create unique index if not exists work_team_one_lead on public.work_team_members (team_id) where is_lead;

-- ---------- KRA sets (per designation, versioned) ----------
create table if not exists public.kra_sets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  designation text not null,
  version int not null default 1,
  effective_from date not null,
  status text not null default 'active' check (status in ('active', 'pending', 'retired')),
  note text,
  created_by uuid references public.tenant_members(id) on delete set null,
  approved_by uuid references public.tenant_members(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (tenant_id, designation, version)
);
create table if not exists public.kras (
  id uuid primary key default gen_random_uuid(),
  kra_set_id uuid not null references public.kra_sets(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null,
  name text not null,
  weight numeric not null check (weight >= 0 and weight <= 100),
  section text check (section in ('A', 'B')),
  daily_task text,
  weekly_task text,
  monthly_target text,
  rated_by text not null default 'team_lead' check (rated_by in ('team_lead', 'admin_hr', 'owner', 'auto')),
  sort_order int not null default 0
);

-- ---------- tasks (KRA tasks are created from KRAs; add-on tasks by people) ----------
create table if not exists public.work_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  title text not null,
  kind text not null default 'addon' check (kind in ('kra', 'addon')),
  kra_id uuid references public.kras(id) on delete set null,
  frequency text check (frequency in ('daily', 'weekly', 'monthly')),
  team_id uuid references public.work_teams(id) on delete set null,
  assigned_to uuid not null references public.tenant_members(id) on delete cascade,
  assigned_by uuid references public.tenant_members(id) on delete set null,
  due_on date not null default current_date,
  priority text not null default 'normal' check (priority in ('normal', 'high', 'urgent')),
  status text not null default 'open' check (status in ('open', 'submitted', 'verified', 'sent_back')),
  proof_type text check (proof_type in ('link', 'file', 'screenshot', 'note', 'auto')),
  proof_value text,
  proof_note text,
  submitted_at timestamptz,
  reviewed_by uuid references public.tenant_members(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists work_tasks_member_due on public.work_tasks (tenant_id, assigned_to, due_on);
create index if not exists work_tasks_team on public.work_tasks (team_id, status);

-- ---------- monthly scorecards ----------
create table if not exists public.scorecards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  member_id uuid not null references public.tenant_members(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  kra_set_id uuid references public.kra_sets(id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'submitted', 'sent_back', 'approved', 'published')),
  total numeric,
  submitted_by uuid references public.tenant_members(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references public.tenant_members(id) on delete set null,
  published_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (member_id, month)
);
create table if not exists public.scorecard_items (
  scorecard_id uuid not null references public.scorecards(id) on delete cascade,
  kra_id uuid not null references public.kras(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  rating int check (rating between 1 and 10),
  rated_by uuid references public.tenant_members(id) on delete set null,
  primary key (scorecard_id, kra_id)
);

-- ---------- approval requests ----------
create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('purchase', 'refund', 'kra_change', 'other')),
  details text not null,
  amount numeric check (amount >= 0),
  proof_url text,
  requested_by uuid not null references public.tenant_members(id) on delete cascade,
  team_id uuid references public.work_teams(id) on delete set null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references public.tenant_members(id) on delete set null,
  decided_note text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists approval_requests_tenant on public.approval_requests (tenant_id, status, created_at desc);

-- ---------- security: members read their workspace; writes follow permissions ----------
do $$
declare t text;
begin
  foreach t in array array['work_teams','work_team_members','kra_sets','kras','work_tasks','scorecards','scorecard_items','approval_requests'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy "%s: read" on public.%I for select using (private.is_member(tenant_id) or private.is_platform_owner())', t, t);
  end loop;
end $$;
create policy "work_teams: write" on public.work_teams for all
  using (private.has_permission(tenant_id, 'teams', 'edit')) with check (private.has_permission(tenant_id, 'teams', 'edit'));
create policy "work_team_members: write" on public.work_team_members for all
  using (private.has_permission(tenant_id, 'teams', 'edit')) with check (private.has_permission(tenant_id, 'teams', 'edit'));
create policy "kra_sets: write" on public.kra_sets for all
  using (private.has_permission(tenant_id, 'kra', 'edit')) with check (private.has_permission(tenant_id, 'kra', 'edit'));
create policy "kras: write" on public.kras for all
  using (private.has_permission(tenant_id, 'kra', 'edit')) with check (private.has_permission(tenant_id, 'kra', 'edit'));
-- tasks: any member of the workspace can add and update (team checks are done in the app for now)
create policy "work_tasks: write" on public.work_tasks for all
  using (private.is_member(tenant_id)) with check (private.is_member(tenant_id));
create policy "scorecards: write" on public.scorecards for all
  using (private.has_permission(tenant_id, 'scorecards', 'rate')) with check (private.has_permission(tenant_id, 'scorecards', 'rate'));
create policy "scorecard_items: write" on public.scorecard_items for all
  using (private.has_permission(tenant_id, 'scorecards', 'rate')) with check (private.has_permission(tenant_id, 'scorecards', 'rate'));
create policy "approval_requests: add" on public.approval_requests for insert
  with check (private.is_member(tenant_id));
create policy "approval_requests: decide" on public.approval_requests for update
  using (private.has_permission(tenant_id, 'requests', 'approve')) with check (private.has_permission(tenant_id, 'requests', 'approve'));

create trigger work_teams_set_updated_at before update on public.work_teams for each row execute function public.set_updated_at();
create trigger work_tasks_set_updated_at before update on public.work_tasks for each row execute function public.set_updated_at();
create trigger scorecards_set_updated_at before update on public.scorecards for each row execute function public.set_updated_at();
