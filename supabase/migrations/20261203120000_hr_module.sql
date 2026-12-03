-- HR module, stage 1: HR settings (late-mark rule, extra days, leave policy, per-day salary, pay slip details) and
-- each team member's HR details (employee ID, basic salary, UAN, PF, bank). Office timings stay in attendance_settings
-- (+ office_out). Permissions: hr.settings (HR settings), hr.staff (staff HR details, salaries).

alter table public.attendance_settings add column if not exists office_out time not null default '19:00';

create table if not exists public.hr_settings (
  tenant_id uuid primary key references public.tenants(id),
  -- late marks: null = only counted; N = every N late marks cut half a day's pay
  late_marks_per_half_day int check (late_marks_per_half_day is null or late_marks_per_half_day between 1 and 31),
  -- working on a weekly off or holiday: 'per_day' = paid one day's salary, 'none' = not paid
  extra_day_pay text not null default 'per_day' check (extra_day_pay in ('per_day', 'none')),
  paid_leaves_per_month numeric(4, 1) not null default 0 check (paid_leaves_per_month >= 0 and paid_leaves_per_month <= 31),
  carry_forward_leaves boolean not null default false,
  -- one day's salary = basic ÷ working days in the month | ÷ 30 | ÷ days in the month
  per_day_basis text not null default 'working_days' check (per_day_basis in ('working_days', 'thirty', 'month_days')),
  -- pay slip
  slip_company text,
  slip_regd_no text,
  slip_address text,
  slip_logo text,
  slip_signatory text,
  slip_signatory_title text not null default 'Managing Director',
  slip_signature text,
  updated_at timestamptz not null default now()
);

alter table public.hr_settings enable row level security;
drop policy if exists "hr_settings: read" on public.hr_settings;
create policy "hr_settings: read" on public.hr_settings
  for select using (private.is_member(tenant_id) or private.is_platform_owner());
drop policy if exists "hr_settings: write" on public.hr_settings;
create policy "hr_settings: write" on public.hr_settings
  for all using (private.has_permission(tenant_id, 'hr', 'settings')) with check (private.has_permission(tenant_id, 'hr', 'settings'));
grant select, insert, update on public.hr_settings to authenticated;

-- HR settings also edit the office timings
drop policy if exists "attendance_settings: hr write" on public.attendance_settings;
create policy "attendance_settings: hr write" on public.attendance_settings
  for all using (private.has_permission(tenant_id, 'hr', 'settings')) with check (private.has_permission(tenant_id, 'hr', 'settings'));

create table if not exists public.hr_staff (
  member_id uuid primary key references public.tenant_members(id),
  tenant_id uuid not null references public.tenants(id),
  employee_code text,
  basic_salary numeric(12, 2) check (basic_salary is null or basic_salary >= 0),
  uan text,
  pf_no text,
  pan text,
  bank_name text,
  bank_account text,
  bank_ifsc text,
  updated_at timestamptz not null default now()
);
create index if not exists hr_staff_tenant on public.hr_staff (tenant_id);

alter table public.hr_staff enable row level security;
-- HR sees everyone's; each person sees their own
drop policy if exists "hr_staff: read" on public.hr_staff;
create policy "hr_staff: read" on public.hr_staff
  for select using (private.has_permission(tenant_id, 'hr', 'staff') or member_id = private.my_member_id(tenant_id));
drop policy if exists "hr_staff: write" on public.hr_staff;
create policy "hr_staff: write" on public.hr_staff
  for all using (private.has_permission(tenant_id, 'hr', 'staff'))
  with check (
    private.has_permission(tenant_id, 'hr', 'staff')
    and exists (select 1 from public.tenant_members m where m.id = member_id and m.tenant_id = hr_staff.tenant_id)
  );
grant select, insert, update on public.hr_staff to authenticated;
