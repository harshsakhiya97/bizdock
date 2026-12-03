-- HR module, stages 2–3: holidays, leave requests (with approval) and monthly salaries (pay slips).
-- Permissions: hr.holidays (add / edit / delete holidays), hr.leaves (see and decide everyone's leave),
-- hr.summary (monthly summary), hr.salary (salaries, status, slips). Everyone sees holidays and their own leave.

create table if not exists public.hr_holidays (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  name text not null check (length(trim(name)) between 1 and 120),
  holiday_date date not null,
  kind text not null default 'full' check (kind in ('full', 'half')),
  start_time time,
  end_time time,
  created_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hr_holidays_day on public.hr_holidays (tenant_id, holiday_date);
alter table public.hr_holidays enable row level security;
drop policy if exists "hr_holidays: read" on public.hr_holidays;
create policy "hr_holidays: read" on public.hr_holidays for select using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists "hr_holidays: write" on public.hr_holidays;
create policy "hr_holidays: write" on public.hr_holidays
  for all using (private.has_permission(tenant_id, 'hr', 'holidays')) with check (private.has_permission(tenant_id, 'hr', 'holidays'));
grant select, insert, update, delete on public.hr_holidays to authenticated;

create table if not exists public.hr_leaves (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  member_id uuid not null references public.tenant_members(id),
  from_date date not null,
  to_date date not null,
  kind text not null default 'full' check (kind in ('full', 'half')),
  start_time time,
  end_time time,
  reason text not null check (length(trim(reason)) between 1 and 1000),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'cancelled')),
  comment text,
  decided_by uuid references public.tenant_members(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (to_date >= from_date)
);
create index if not exists hr_leaves_member on public.hr_leaves (tenant_id, member_id, from_date);
alter table public.hr_leaves enable row level security;
drop policy if exists "hr_leaves: read" on public.hr_leaves;
create policy "hr_leaves: read" on public.hr_leaves
  for select using (member_id = private.my_member_id(tenant_id) or private.has_permission(tenant_id, 'hr', 'leaves')
                    or private.has_permission(tenant_id, 'hr', 'salary') or private.has_permission(tenant_id, 'hr', 'summary')
                    or private.area_scope(tenant_id, 'attendance') = 'all');
grant select on public.hr_leaves to authenticated;

-- apply for leave (yourself)
create or replace function public.hr_leave_request(p_tenant uuid, p_from date, p_to date, p_kind text, p_start time, p_end time, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  v uuid;
begin
  if me is null then raise exception 'You are not part of this workspace.'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick the leave dates (the end can’t be before the start).'; end if;
  if p_kind = 'half' and p_to <> p_from then raise exception 'A half-day leave is one day.'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Write the reason.'; end if;
  if exists (select 1 from public.hr_leaves l where l.member_id = me and l.status in ('requested', 'approved') and l.from_date <= p_to and l.to_date >= p_from) then
    raise exception 'You already have a leave request on these dates.';
  end if;
  insert into public.hr_leaves (tenant_id, member_id, from_date, to_date, kind, start_time, end_time, reason)
  values (p_tenant, me, p_from, p_to, coalesce(nullif(p_kind, ''), 'full'), case when p_kind = 'half' then p_start end, case when p_kind = 'half' then p_end end, trim(p_reason))
  returning id into v;
  return v;
end $$;

-- HR: approve / reject (with a comment)
create or replace function public.hr_leave_decide(p_id uuid, p_status text, p_comment text)
returns void language plpgsql security definer set search_path = '' as $$
declare l public.hr_leaves;
begin
  select * into l from public.hr_leaves where id = p_id;
  if l.id is null then raise exception 'Leave request not found.'; end if;
  if not private.has_permission(l.tenant_id, 'hr', 'leaves') then raise exception 'Only HR can approve or reject leave.'; end if;
  if p_status not in ('approved', 'rejected') then raise exception 'Approve or reject.'; end if;
  if l.status = 'cancelled' then raise exception 'This request was cancelled.'; end if;
  update public.hr_leaves set status = p_status, comment = nullif(trim(p_comment), ''), decided_by = private.my_member_id(l.tenant_id), decided_at = now()
  where id = p_id;
end $$;

-- cancel your own request (before it is decided)
create or replace function public.hr_leave_cancel(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l public.hr_leaves;
begin
  select * into l from public.hr_leaves where id = p_id;
  if l.id is null then raise exception 'Leave request not found.'; end if;
  if l.member_id is distinct from private.my_member_id(l.tenant_id) then raise exception 'You can cancel only your own request.'; end if;
  if l.status <> 'requested' then raise exception 'Only a request not yet decided can be cancelled.'; end if;
  update public.hr_leaves set status = 'cancelled' where id = p_id;
end $$;

revoke all on function public.hr_leave_request(uuid, date, date, text, time, time, text) from public, anon;
revoke all on function public.hr_leave_decide(uuid, text, text) from public, anon;
revoke all on function public.hr_leave_cancel(uuid) from public, anon;
grant execute on function public.hr_leave_request(uuid, date, date, text, time, time, text) to authenticated;
grant execute on function public.hr_leave_decide(uuid, text, text) to authenticated;
grant execute on function public.hr_leave_cancel(uuid) to authenticated;

create table if not exists public.hr_salaries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  member_id uuid not null references public.tenant_members(id),
  month date not null check (extract(day from month) = 1),
  basic numeric(12, 2) not null default 0,
  per_day numeric(12, 2) not null default 0,
  total_days numeric(5, 1) not null default 0,
  paid_days numeric(5, 1) not null default 0,
  present numeric(5, 1) not null default 0,
  absent numeric(5, 1) not null default 0,
  half_days int not null default 0,
  late_marks int not null default 0,
  extra_days int not null default 0,
  holidays int not null default 0,
  leaves_taken numeric(5, 1) not null default 0,
  paid_leaves_used numeric(5, 1) not null default 0,
  leave_left numeric(5, 1) not null default 0,
  absent_amt numeric(12, 2) not null default 0,
  extra_amt numeric(12, 2) not null default 0,
  other_allowances numeric(12, 2) not null default 0,
  incentives numeric(12, 2) not null default 0,
  deduction numeric(12, 2) not null default 0,
  net numeric(12, 2) not null default 0,
  remark text,
  status text not null default 'pending' check (status in ('pending', 'paid')),
  payment_type text,
  payment_remark text,
  paid_at timestamptz,
  created_by uuid references public.tenant_members(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (member_id, month)
);
create index if not exists hr_salaries_month on public.hr_salaries (tenant_id, month);
alter table public.hr_salaries enable row level security;
drop policy if exists "hr_salaries: read" on public.hr_salaries;
create policy "hr_salaries: read" on public.hr_salaries
  for select using (private.has_permission(tenant_id, 'hr', 'salary') or member_id = private.my_member_id(tenant_id));
drop policy if exists "hr_salaries: write" on public.hr_salaries;
create policy "hr_salaries: write" on public.hr_salaries
  for insert with check (
    private.has_permission(tenant_id, 'hr', 'salary')
    and exists (select 1 from public.tenant_members m where m.id = member_id and m.tenant_id = hr_salaries.tenant_id)
  );
drop policy if exists "hr_salaries: update" on public.hr_salaries;
create policy "hr_salaries: update" on public.hr_salaries
  for update using (private.has_permission(tenant_id, 'hr', 'salary')) with check (private.has_permission(tenant_id, 'hr', 'salary'));
grant select, insert, update on public.hr_salaries to authenticated;
