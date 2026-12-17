-- Reports → Revenue Report (management / CEO reports, Parikshit Sir first; works for any workspace).
-- Only adds functions; reads data, never changes it.
-- Money = payments received (purchase_payments marked paid, on the day paid), plus paid purchases that have no
-- payment rows (on the purchase date). GST is the purchase's GST in proportion to the payment.

create or replace function private.rev_rows(p_tenant uuid, p_from date, p_to date)
returns table (
  lead_id uuid, purchase_id uuid, d date, amount numeric, gst numeric,
  product text, source text, team text, city text, state text
)
language sql stable security definer set search_path to ''
as $$
  with pay as (
    select pu.id purchase_id, pu.lead_id, pp.paid_on d, pp.amount,
           coalesce(pu.gst_amount, 0) * pp.amount / nullif(pu.total_amount, 0) gst,
           pu.product_id, pu.name pname, pp.received_by member_id
    from public.purchase_payments pp
    join public.purchases pu on pu.id = pp.purchase_id
    where pp.tenant_id = p_tenant and pp.status = 'paid' and pp.paid_on between p_from and p_to and pp.amount > 0
      and coalesce(pu.status, '') not in ('failed', 'refunded', 'cancelled')
    union all
    select pu.id, pu.lead_id, pu.purchase_date, pu.paid_amount,
           coalesce(pu.gst_amount, 0) * pu.paid_amount / nullif(pu.total_amount, 0),
           pu.product_id, pu.name, null::uuid
    from public.purchases pu
    where pu.tenant_id = p_tenant and pu.paid_amount > 0 and pu.purchase_date between p_from and p_to
      and coalesce(pu.status, '') not in ('failed', 'refunded', 'cancelled')
      and not exists (select 1 from public.purchase_payments x where x.purchase_id = pu.id and x.status = 'paid')
  )
  select p.lead_id, p.purchase_id, p.d, p.amount, coalesce(p.gst, 0),
         coalesce(nullif(trim(pr.name), ''), nullif(trim(p.pname), ''), 'Other'),
         coalesce(nullif(trim(s.name), ''), 'Not set'),
         coalesce(nullif(trim(pf.full_name), ''), 'Not assigned'),
         coalesce(nullif(initcap(trim(l.city)), ''), 'Not set'),
         coalesce(nullif(trim(l.bill_state), ''), 'Not set')
  from pay p
  left join public.products pr on pr.id = p.product_id
  left join public.leads l on l.id = p.lead_id
  left join public.lead_sources s on s.id = l.source_id
  left join public.tenant_members m on m.id = coalesce(p.member_id, l.owner_id)
  left join public.profiles pf on pf.id = m.user_id
$$;
revoke all on function private.rev_rows(uuid, date, date) from public, anon, authenticated;

-- The report: totals for the dates (and the same number of days before), and the breakups.
create or replace function public.rev_report(p_tenant uuid, p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare
  v_days int := p_to - p_from + 1;
  v_pfrom date := p_from - (p_to - p_from + 1);
  v_pto date := p_from - 1;
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_fy date;
  r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Pick the dates'; end if;
  v_fy := make_date(extract(year from v_today)::int - case when extract(month from v_today) < 4 then 1 else 0 end, 4, 1);

  with cur as (select * from private.rev_rows(p_tenant, p_from, p_to)),
  prev as (select * from private.rev_rows(p_tenant, v_pfrom, v_pto)),
  yr as (select * from private.rev_rows(p_tenant, least(date_trunc('month', p_to)::date - interval '11 months', v_fy - 1)::date, greatest(p_to, v_today))),
  -- the first payment of each buyer ever (new vs repeat)
  firsts as (
    select lead_id, min(d) first_d from private.rev_rows(p_tenant, '2000-01-01', p_to) group by lead_id
  ),
  dim as (
    select 'product' k, product v, amount, gst, lead_id, 'cur' w from cur
    union all select 'source', source, amount, gst, lead_id, 'cur' from cur
    union all select 'team', team, amount, gst, lead_id, 'cur' from cur
    union all select 'city', city, amount, gst, lead_id, 'cur' from cur
    union all select 'state', state, amount, gst, lead_id, 'cur' from cur
    union all select 'product', product, amount, gst, lead_id, 'prev' from prev
    union all select 'source', source, amount, gst, lead_id, 'prev' from prev
    union all select 'team', team, amount, gst, lead_id, 'prev' from prev
    union all select 'city', city, amount, gst, lead_id, 'prev' from prev
    union all select 'state', state, amount, gst, lead_id, 'prev' from prev
  ),
  by_dim as (
    select k, jsonb_agg(jsonb_build_object('name', v, 'amount', round(a), 'count', c, 'buyers', b, 'prev', round(pa)) order by a desc, pa desc) j
    from (
      select k, v,
             coalesce(sum(amount) filter (where w = 'cur'), 0) a,
             count(*) filter (where w = 'cur') c,
             count(distinct lead_id) filter (where w = 'cur') b,
             coalesce(sum(amount) filter (where w = 'prev'), 0) pa
      from dim group by k, v
    ) x
    where a > 0 or pa > 0
    group by k
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'prev_from', v_pfrom, 'prev_to', v_pto, 'days', v_days,
    'cur', (select jsonb_build_object(
              'amount', round(coalesce(sum(amount), 0)), 'gst', round(coalesce(sum(gst), 0)),
              'payments', count(*), 'buyers', count(distinct lead_id),
              'new_buyers', (select count(*) from firsts f where f.first_d between p_from and p_to),
              'new_amount', round(coalesce(sum(amount) filter (where lead_id in (select f.lead_id from firsts f where f.first_d between p_from and p_to)), 0))
            ) from cur),
    'prev', (select jsonb_build_object(
              'amount', round(coalesce(sum(amount), 0)), 'gst', round(coalesce(sum(gst), 0)),
              'payments', count(*), 'buyers', count(distinct lead_id),
              'new_buyers', (select count(*) from firsts f where f.first_d between v_pfrom and v_pto)
            ) from prev),
    'quick', (select jsonb_build_object(
              'today', round(coalesce(sum(amount) filter (where d = v_today), 0)),
              'yesterday', round(coalesce(sum(amount) filter (where d = v_today - 1), 0)),
              'week', round(coalesce(sum(amount) filter (where d >= date_trunc('week', v_today)::date and d <= v_today), 0)),
              'month', round(coalesce(sum(amount) filter (where d >= date_trunc('month', v_today)::date and d <= v_today), 0)),
              'last_month', round(coalesce(sum(amount) filter (where d >= (date_trunc('month', v_today) - interval '1 month')::date and d < date_trunc('month', v_today)::date), 0)),
              'fy', round(coalesce(sum(amount) filter (where d >= v_fy and d <= v_today), 0)),
              'fy_from', v_fy
            ) from yr),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', to_char(m, 'YYYY-MM'), 'amount', round(coalesce(a, 0))) order by m), '[]'::jsonb)
               from generate_series(date_trunc('month', p_to) - interval '11 months', date_trunc('month', p_to), interval '1 month') m
               left join lateral (select sum(amount) a from yr where date_trunc('month', yr.d) = m) s on true),
    'days_list', case when v_days <= 62 then
               (select coalesce(jsonb_agg(jsonb_build_object('d', g::date, 'amount', round(coalesce(a, 0)), 'count', coalesce(c, 0)) order by g), '[]'::jsonb)
                from generate_series(p_from, p_to, interval '1 day') g
                left join lateral (select sum(amount) a, count(*) c from cur where cur.d = g::date) s on true)
             else null end,
    'by', coalesce((select jsonb_object_agg(k, j) from by_dim), '{}'::jsonb)
  ) into r;
  return r;
end $$;
grant execute on function public.rev_report(uuid, date, date) to authenticated;

-- The people behind a number of the Revenue Report.
-- p_dim: all | new | product | source | team | city | state | day ; p_key: the name (or the day, YYYY-MM-DD)
create or replace function public.rev_report_people(p_tenant uuid, p_from date, p_to date, p_dim text, p_key text)
returns table (lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  with cur as (select * from private.rev_rows(p_tenant, p_from, p_to)),
  firsts as (select x.lead_id, min(x.d) first_d from private.rev_rows(p_tenant, '2000-01-01', p_to) x group by x.lead_id),
  pick as (
    select * from cur c
    where case p_dim
      when 'all' then true
      when 'new' then c.lead_id in (select f.lead_id from firsts f where f.first_d between p_from and p_to)
      when 'product' then c.product = p_key
      when 'source' then c.source = p_key
      when 'team' then c.team = p_key
      when 'city' then c.city = p_key
      when 'state' then c.state = p_key
      when 'day' then c.d = p_key::date
      else false end
  )
  select l.id, trim(concat_ws(' ', l.first_name, l.last_name)), l.phone, l.email, p.d, round(p.amount, 2),
         concat_ws(' · ', p.product, case when p.team <> 'Not assigned' then p.team end)
  from pick p join public.leads l on l.id = p.lead_id
  order by p.d desc, p.amount desc;
end $$;
grant execute on function public.rev_report_people(uuid, date, date, text, text) to authenticated;
