-- Checkout task summary: member -> their team lead(s); lead -> Owner.
-- A member whose team has no lead sends nothing (no fallback to the Owner).
CREATE OR REPLACE FUNCTION public.checkout_task_summary(p_tenant uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  me uuid := private.my_member_id(p_tenant);
  at timestamptz; leads_any boolean; n int := 0; r record;
begin
  if me is null or not exists (select 1 from public.tenants where id = p_tenant and 'checkout-task-summary' = any(coalesce(extra_pages, '{}'))) then return 0; end if;
  if exists (select 1 from public.tenant_members m left join public.roles ro on ro.id = m.role_id where m.id = me and (m.is_support or ro.level <= 1)) then return 0; end if;
  select coalesce(a.check_out, now()) into at from public.attendance a where a.member_id = me and a.work_date = private.today_in(p_tenant);
  leads_any := exists (select 1 from public.work_team_members w where w.member_id = me and w.is_lead and w.retired_at is null)
            or exists (select 1 from public.tenant_members m where m.id = me and m.is_team_lead);
  for r in
    with leads as (
      select distinct l.member_id id from public.work_team_members mine
        join public.work_team_members l on l.team_id = mine.team_id and l.is_lead and l.retired_at is null and l.member_id <> me
       where mine.member_id = me and mine.retired_at is null and not leads_any
    ), owners as (
      select m.id from public.tenant_members m join public.roles ro on ro.id = m.role_id
       where m.tenant_id = p_tenant and m.status = 'active' and not m.is_support and ro.level = 1
    ), whom as (
      select id from leads
      union select id from owners where leads_any
    )
    select m.id, p.full_name, p.phone from whom w join public.tenant_members m on m.id = w.id and m.status = 'active'
      left join public.profiles p on p.id = m.user_id
  loop
    if coalesce(r.phone, '') <> '' then
      perform private.send_task_summary(p_tenant, me, r.phone, r.full_name, coalesce(at, now()));
      n := n + 1;
    end if;
  end loop;
  return n;
end $function$;
