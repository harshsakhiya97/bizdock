-- Expense Tracker fixes (only adds / replaces with the same result for old data):
-- 1. ITC: a GST bill whose GST is claimed (expenses.itc_claim, on by default) costs its amount WITHOUT the GST in the P&L
--    (the GST comes back as input tax credit). GST not claimed (blocked credit, food, …) stays a cost.
-- 2. One number everywhere: the owner dashboard's expenses now come from the same lines as the Expense Tracker:
--    the business split by %, Quarterly / Yearly spread month by month (on the same date each month), less claimed GST.
--    Old expenses (one-time, no split, not GST) give exactly what the dashboard showed before.

alter table public.expenses add column if not exists itc_claim boolean not null default true;

-- what an expense costs in the P&L (before spreading and splitting)
create or replace function private.expense_cost(e public.expenses)
returns numeric language sql immutable set search_path = '' as $$
  select greatest(0, e.amount - case when e.is_gst and e.itc_claim
                                     then least(e.amount, coalesce(e.igst, 0) + coalesce(e.cgst, 0) + coalesce(e.sgst, 0) + coalesce(e.cess, 0))
                                     else 0 end)
$$;

create or replace function private.expense_lines(p_tenant uuid)
returns table (expense_id uuid, bid uuid, month date, amt numeric, category text)
language sql stable security definer set search_path = '' as $$
  select e.id,
         coalesce(nullif(s.v ->> 'business_id', '')::uuid, e.business_id),
         (date_trunc('month', e.spent_on) + make_interval(months => k))::date,
         (case when k = nn.n - 1 then c.cost - round(c.cost / nn.n, 2) * (nn.n - 1) else round(c.cost / nn.n, 2) end)
           * coalesce(nullif(s.v ->> 'pct', '')::numeric, 100) / 100,
         e.category
    from public.expenses e
    cross join lateral (select private.expense_cost(e) cost) c
    cross join lateral (select case e.period when 'quarterly' then 3 when 'yearly' then 12 else 1 end n) nn
    cross join lateral generate_series(0, nn.n - 1) k
    cross join lateral jsonb_array_elements(case when jsonb_typeof(e.splits) = 'array' and jsonb_array_length(e.splits) > 0 then e.splits else '[null]'::jsonb end) s(v)
   where e.tenant_id = p_tenant and e.deleted_at is null and not e.is_draft and not e.outside
$$;
revoke all on function private.expense_lines(uuid) from public, anon, authenticated;

-- the same lines by day (a spread plan's later months on the same date of each month), for the owner dashboard
create or replace function private.expense_days(p_tenant uuid, p_from date, p_to date)
returns table (bid uuid, day date, amt numeric, category text)
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(s.v ->> 'business_id', '')::uuid, e.business_id),
         (e.spent_on + make_interval(months => k))::date,
         (case when k = nn.n - 1 then c.cost - round(c.cost / nn.n, 2) * (nn.n - 1) else round(c.cost / nn.n, 2) end)
           * coalesce(nullif(s.v ->> 'pct', '')::numeric, 100) / 100,
         e.category
    from public.expenses e
    cross join lateral (select private.expense_cost(e) cost) c
    cross join lateral (select case e.period when 'quarterly' then 3 when 'yearly' then 12 else 1 end n) nn
    cross join lateral generate_series(0, nn.n - 1) k
    cross join lateral jsonb_array_elements(case when jsonb_typeof(e.splits) = 'array' and jsonb_array_length(e.splits) > 0 then e.splits else '[null]'::jsonb end) s(v)
   where e.tenant_id = p_tenant and e.deleted_at is null and not e.is_draft and not e.outside
     and e.spent_on between p_from - 366 and p_to
     and (e.spent_on + make_interval(months => k))::date between p_from and p_to
$$;
revoke all on function private.expense_days(uuid, date, date) from public, anon, authenticated;

-- owner dashboard: its expenses from the lines above
do $$
declare d text; o text; n text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname = 'owner_dashboard';
  o := 'select coalesce(e.business_id, b.zero) bid, e.spent_on as day, e.amount::numeric amt, e.category
      from public.expenses e, b where e.tenant_id = p_tenant and e.spent_on between b.pf and b.t and e.deleted_at is null and not e.is_draft and not e.outside';
  n := 'select coalesce(x.bid, b.zero) bid, x.day, x.amt, x.category
      from b, private.expense_days(p_tenant, b.pf, b.t) x';
  if position(o in d) > 0 then
    execute replace(d, o, n);
  elsif position('private.expense_days' in d) = 0 then
    raise exception 'owner_dashboard: expenses part not found';
  end if;
end $$;
