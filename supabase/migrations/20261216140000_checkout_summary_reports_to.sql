-- Check-out task summary: sent to the person they report to (Team Members / Staff details → Reports to),
-- instead of their team leads (members) or the Owner (leads). Nobody set = nothing sent.
-- Only workspaces with the 'checkout-task-summary' page use this (Dr. Amiett Kumar). No data changes.
create or replace function public.checkout_task_summary(p_tenant uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  me uuid := private.my_member_id(p_tenant);
  at timestamptz; n int := 0; r record;
begin
  if me is null or not exists (select 1 from public.tenants where id = p_tenant and 'checkout-task-summary' = any(coalesce(extra_pages, '{}'))) then return 0; end if;
  if exists (select 1 from public.tenant_members m left join public.roles ro on ro.id = m.role_id where m.id = me and (m.is_support or ro.level <= 1)) then return 0; end if;
  select coalesce(a.check_out, now()) into at from public.attendance a where a.member_id = me and a.work_date = private.today_in(p_tenant);
  for r in
    select b.id, p.full_name, p.phone
      from public.tenant_members m
      join public.tenant_members b on b.id = m.reports_to and b.tenant_id = p_tenant and b.status = 'active' and b.id <> me
      left join public.profiles p on p.id = b.user_id
     where m.id = me
  loop
    if coalesce(r.phone, '') <> '' then
      perform private.send_task_summary(p_tenant, me, r.phone, r.full_name, coalesce(at, now()));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
