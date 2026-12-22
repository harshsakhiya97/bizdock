-- Inner Circle → "Export as sheet": the CRM's own copy of the "Inner Circle - Payments Tracker" tab of one year, same columns
-- (S no, Name, Mo. No., Email Id, Enrollment, Renewal, Payable, Old Due, Due Till Date, Renewal Amount, Paid Till Date,
-- Pending Till Date, Remarks, then Bank / Amount / Date for each payment), so the client can check the import against the sheet.
-- Read only. How each column is worked out from the CRM, for year Y:
--   people         everyone with an Inner Circle subscription running in Y, or a payment in Y
--   Enrollment     start of the person's current subscription (the latest one started by the end of Y); Renewal = its end + 1 day
--   Renewal Amount that subscription's amount, when it starts in Y (or later); blank when it started before Y
--   Old Due        all subscriptions started before Y, less every payment before Y
--   Paid Till Date payments in Y (a payment with no date counts in its subscription's start year; one paid in the
--                  31 days before its subscription's year counts in that year)
--   Payable = Old Due + Renewal Amount; Due Till Date = Old Due − Paid; Pending Till Date = Payable − Paid
create or replace function public.ic_sheet_export(p_tenant uuid, p_year int)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare y0 date := make_date(p_year, 1, 1); y1 date := make_date(p_year, 12, 31); res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with plan as (
    select id from public.subscription_plans where tenant_id = p_tenant and name ilike 'Inner Circle%'),
  s as (
    select su.* from public.subscriptions su
     where su.tenant_id = p_tenant and su.plan_id in (select id from plan) and su.cancelled_at is null),
  pay as (
    select su.lead_id, p.subscription_id, p.amount, p.paid_on, p.mode, p.created_at,
           (case when p.paid_on is null then extract(year from su.start_date)
                 -- paid in the last month before the subscription's year: counted in that year (as the sheet does)
                 when p.paid_on < su.start_date and p.paid_on >= make_date(extract(year from su.start_date)::int, 1, 1) - 31 then extract(year from su.start_date)
                 else extract(year from p.paid_on) end)::int yr
      from public.subscription_payments p join s su on su.id = p.subscription_id),
  who as (
    select distinct lead_id from s where start_date <= y1 and end_date >= y0
    union select distinct lead_id from pay where yr = p_year),
  cur as (
    select distinct on (w.lead_id) w.lead_id, s.id, s.start_date, s.end_date, s.amount, s.note
      from who w join s on s.lead_id = w.lead_id
     order by w.lead_id, (s.start_date <= y1) desc, case when s.start_date <= y1 then s.start_date end desc nulls last, s.start_date),
  calc as (
    select c.*, l.first_name, l.last_name, l.phone, l.email,
           case when c.start_date >= y0 then c.amount end renewal_amt,
           coalesce((select sum(x.amount) from s x where x.lead_id = c.lead_id and x.start_date < y0), 0)
             - coalesce((select sum(p.amount) from pay p where p.lead_id = c.lead_id and p.yr < p_year), 0) old_due,
           coalesce((select sum(p.amount) from pay p where p.lead_id = c.lead_id and p.yr = p_year), 0) paid,
           (select jsonb_agg(jsonb_build_object('bank', coalesce(p.mode, ''), 'amount', p.amount, 'date', p.paid_on) order by p.paid_on nulls last, p.created_at)
              from pay p where p.lead_id = c.lead_id and p.yr = p_year) pays
      from cur c join public.leads l on l.id = c.lead_id)
  select coalesce(jsonb_agg(jsonb_build_object(
           'lead_id', lead_id,
           'name', trim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')),
           'phone', coalesce(phone, ''), 'email', coalesce(email, ''),
           'enrollment', start_date, 'renewal', end_date + 1,
           'payable', old_due + coalesce(renewal_amt, 0), 'old_due', old_due, 'due_till_date', old_due - paid,
           'renewal_amount', renewal_amt, 'paid', paid, 'pending', old_due + coalesce(renewal_amt, 0) - paid,
           'remarks', trim(regexp_replace(coalesce(note, ''), '(IC sheet \d{4}( · )?:?\s*)', '', 'g')),
           'payments', coalesce(pays, '[]'::jsonb)) order by start_date, first_name), '[]'::jsonb)
    into res from calc;
  return res;
end $$;
revoke all on function public.ic_sheet_export(uuid, int) from public, anon;
grant execute on function public.ic_sheet_export(uuid, int) to authenticated;
