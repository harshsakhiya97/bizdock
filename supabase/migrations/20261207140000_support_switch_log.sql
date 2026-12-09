-- Support → "switch to this user" (header): every switch is written here by the support-switch edge function.
create table if not exists public.support_switch_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  by_member uuid references public.tenant_members(id) on delete set null,
  to_member uuid references public.tenant_members(id) on delete set null,
  by_email text,
  to_email text,
  at timestamptz not null default now()
);
create index if not exists support_switch_log_tenant on public.support_switch_log (tenant_id, at desc);
alter table public.support_switch_log enable row level security;
-- readable by support and the Owner (level <= 1) of that workspace; written only by the edge function (service key)
drop policy if exists "support_switch_log: staff read" on public.support_switch_log;
create policy "support_switch_log: staff read" on public.support_switch_log for select to authenticated
  using (exists (select 1 from public.tenant_members m join public.roles r on r.id = m.role_id
                  where m.tenant_id = support_switch_log.tenant_id and m.user_id = auth.uid() and m.status = 'active'
                    and (m.is_support or r.level <= 1)));
grant select on public.support_switch_log to authenticated;
