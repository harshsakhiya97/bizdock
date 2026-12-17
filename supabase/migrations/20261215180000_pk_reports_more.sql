-- Reports: Free → Paid, memberships (Happy Parenting Club VIP, Diamond), Customer value; Upgrades: days to the next step.
-- Only adds / replaces functions; reads data, never changes it.

-- Free → Paid: everyone whose first entry with us was free (₹0), by the month of that entry:
-- all, paid (paid for something later), paid30 / paid90 (within 30 / 90 days), never;
-- free = the free course they came in with, first = the first course they paid for
create or replace function private.pk_free_sets(p_tenant uuid)
returns table (m text, lead_id uuid, seg text, d date, amt numeric, free_product text, first_course text)
language sql stable security definer set search_path to ''
as $$
  with b as materialized (select * from private.pk_buys(p_tenant)),
  firsts as (
    select distinct on (x.lead_id) x.lead_id, x.d first_d, x.product first_product, x.paid first_paid_flag
    from b x order by x.lead_id, x.d, x.paid desc
  ),
  fp as (
    select distinct on (x.lead_id) x.lead_id, x.d paid_d, x.product paid_product
    from b x where x.paid order by x.lead_id, x.d
  ),
  spend as (select x.lead_id, sum(x.amt) amt from b x group by 1),
  p as (
    select f.lead_id, f.first_d, f.first_product, fp.paid_d, fp.paid_product, coalesce(s.amt, 0) amt
    from firsts f left join fp on fp.lead_id = f.lead_id left join spend s on s.lead_id = f.lead_id
    where not f.first_paid_flag
  )
  select to_char(first_d, 'YYYY-MM'), lead_id, 'all', first_d, amt, first_product, paid_product from p
  union all select to_char(first_d, 'YYYY-MM'), lead_id, 'paid', paid_d, amt, first_product, paid_product from p where paid_d is not null
  union all select to_char(first_d, 'YYYY-MM'), lead_id, 'paid30', paid_d, amt, first_product, paid_product from p where paid_d <= first_d + 30
  union all select to_char(first_d, 'YYYY-MM'), lead_id, 'paid90', paid_d, amt, first_product, paid_product from p where paid_d <= first_d + 90
  union all select to_char(first_d, 'YYYY-MM'), lead_id, 'never', first_d, 0, first_product, null from p where paid_d is null
$$;
revoke all on function private.pk_free_sets(uuid) from public, anon, authenticated;

create or replace function public.pk_free(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as materialized (select * from private.pk_free_sets(p_tenant)),
  conv as (select s.lead_id, s.d - a.d days from s join s a on a.lead_id = s.lead_id and a.seg = 'all' where s.seg = 'paid')
  select jsonb_build_object(
    'all', (select count(*) from s where seg = 'all'),
    'paid', (select count(*) from s where seg = 'paid'),
    'paid30', (select count(*) from s where seg = 'paid30'),
    'paid90', (select count(*) from s where seg = 'paid90'),
    'never', (select count(*) from s where seg = 'never'),
    'revenue', (select round(coalesce(sum(amt), 0)) from s where seg = 'paid'),
    'median_days', (select round(percentile_cont(0.5) within group (order by days)) from conv),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', m, 'all', a, 'paid', p, 'paid30', p30, 'revenue', rv) order by m), '[]'::jsonb)
               from (select m, count(*) filter (where seg = 'all') a, count(*) filter (where seg = 'paid') p,
                            count(*) filter (where seg = 'paid30') p30, round(coalesce(sum(amt) filter (where seg = 'paid'), 0)) rv
                     from s group by m) x),
    'by_free', (select coalesce(jsonb_agg(jsonb_build_object('name', free_product, 'all', a, 'paid', p) order by a desc), '[]'::jsonb)
                from (select free_product, count(*) filter (where seg = 'all') a, count(*) filter (where seg = 'paid') p
                      from s group by 1 order by 2 desc limit 10) x),
    'first_paid', (select coalesce(jsonb_agg(jsonb_build_object('name', first_course, 'count', c) order by c desc), '[]'::jsonb)
                   from (select first_course, count(*) c from s where seg = 'paid' group by 1 order by 2 desc limit 10) x)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_free(uuid) to authenticated;

-- a membership (vip = Happy Parenting Club, diamond = Diamond Membership): each member by group:
-- all, paid, free (only ₹0 entries), multi (paid more than once: EMIs / renewals), before (paid for something else before),
-- after (paid for something else after), diamond (VIP: took Diamond later), upgraded (Master / Lifetime later),
-- free_paid (free members who paid for anything later)
create or replace function private.pk_mem_sets(p_tenant uuid, p_key text)
returns table (lead_id uuid, seg text, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  with b as materialized (select * from private.pk_buys(p_tenant)),
  mine as (
    select x.* from b x
    where x.product !~* 'old members'
      and case p_key when 'vip' then x.product ~* 'happy parenting club' when 'diamond' then x.product ~* 'diamond' else false end
  ),
  m as (
    select x.lead_id, min(x.d) d, sum(x.amt) amt, count(*) filter (where x.paid) paid_n, bool_or(x.paid) paid
    from mine x group by 1
  ),
  o as (
    select m.lead_id,
           bool_or(x.paid and x.d < m.d) before_,
           bool_or(x.paid and x.d > m.d) after_,
           bool_or(x.paid and x.d >= m.d) any_paid_later,
           bool_or(x.d >= m.d and private.pk_step(x.product, x.paid) = 'diamond') diamond_,
           bool_or(x.d >= m.d and private.pk_step(x.product, x.paid) in ('master', 'mcc_life', 'pcc_life')) up_
    from m join b x on x.lead_id = m.lead_id
    where not (x.product ~* 'happy parenting club' and p_key = 'vip') and not (x.product ~* 'diamond' and p_key = 'diamond')
    group by 1
  )
  select m.lead_id, 'all', m.d, m.amt from m
  union all select m.lead_id, case when m.paid then 'paid' else 'free' end, m.d, m.amt from m
  union all select m.lead_id, 'multi', m.d, m.amt from m where m.paid_n > 1
  union all select m.lead_id, 'before', m.d, m.amt from m join o using (lead_id) where o.before_
  union all select m.lead_id, 'after', m.d, m.amt from m join o using (lead_id) where o.after_
  union all select m.lead_id, 'diamond', m.d, m.amt from m join o using (lead_id) where o.diamond_ and p_key = 'vip'
  union all select m.lead_id, 'upgraded', m.d, m.amt from m join o using (lead_id) where o.up_
  union all select m.lead_id, 'free_paid', m.d, m.amt from m join o using (lead_id) where not m.paid and o.any_paid_later
$$;
revoke all on function private.pk_mem_sets(uuid, text) from public, anon, authenticated;

create or replace function public.pk_membership(p_tenant uuid, p_key text)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as materialized (select * from private.pk_mem_sets(p_tenant, p_key)),
  b as materialized (select * from private.pk_buys(p_tenant)),
  mine as (
    select x.* from b x where x.product !~* 'old members'
      and case p_key when 'vip' then x.product ~* 'happy parenting club' when 'diamond' then x.product ~* 'diamond' else false end
  ),
  m as (select x.lead_id, min(x.d) d from mine x group by 1),
  before_ as (select x.product, count(distinct x.lead_id) c from m join b x on x.lead_id = m.lead_id and x.paid and x.d < m.d
              where x.lead_id is not null and x.product not in (select distinct product from mine) group by 1),
  after_ as (select x.product, count(distinct x.lead_id) c, round(sum(x.amt)) a from m join b x on x.lead_id = m.lead_id and x.paid and x.d > m.d
             where x.product not in (select distinct product from mine) group by 1)
  select jsonb_build_object(
    'counts', (select coalesce(jsonb_object_agg(seg, c), '{}'::jsonb) from (select seg, count(*) c from s group by 1) x),
    'revenue', (select round(coalesce(sum(amt), 0)) from mine),
    'payments', (select count(*) from mine where paid),
    'first', (select min(d) from mine),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', mm, 'paid', p, 'free', f, 'revenue', rv) order by mm), '[]'::jsonb)
               from (select to_char(s.d, 'YYYY-MM') mm, count(*) filter (where seg = 'paid') p, count(*) filter (where seg = 'free') f,
                            round(coalesce(sum(amt) filter (where seg = 'paid'), 0)) rv
                     from s group by 1) x),
    'before', (select coalesce(jsonb_agg(jsonb_build_object('name', product, 'count', c) order by c desc), '[]'::jsonb) from (select * from before_ order by c desc limit 8) t),
    'after', (select coalesce(jsonb_agg(jsonb_build_object('name', product, 'count', c, 'revenue', a) order by c desc), '[]'::jsonb) from (select * from after_ order by c desc limit 8) t)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_membership(uuid, text) to authenticated;

-- Customer value: every paying customer by what they spent in all and how many courses they paid for
create or replace function private.pk_value_sets(p_tenant uuid)
returns table (lead_id uuid, bucket text, courses int, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  select c.lead_id,
         case when c.amt < 5000 then 'a' when c.amt < 25000 then 'b' when c.amt < 100000 then 'c' else 'd' end,
         c.courses, c.last_d, c.amt
  from (
    select x.lead_id, sum(x.amt) amt, count(distinct x.product)::int courses, max(x.d) last_d
    from private.pk_buys(p_tenant) x where x.paid group by 1
  ) c
$$;
revoke all on function private.pk_value_sets(uuid) from public, anon, authenticated;

create or replace function public.pk_value(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as materialized (select * from private.pk_value_sets(p_tenant))
  select jsonb_build_object(
    'customers', (select count(*) from s),
    'total', (select round(coalesce(sum(amt), 0)) from s),
    'median', (select round(percentile_cont(0.5) within group (order by amt)) from s),
    'top50_rs', (select round(coalesce(sum(amt), 0)) from (select amt from s order by amt desc limit 50) t),
    'top10_rs', (select round(coalesce(sum(amt), 0)) from (select amt from s order by amt desc limit 10) t),
    'buckets', (select coalesce(jsonb_object_agg(bucket, jsonb_build_object('people', c, 'revenue', rv)), '{}'::jsonb)
                from (select bucket, count(*) c, round(sum(amt)) rv from s group by 1) x),
    'courses', (select coalesce(jsonb_agg(jsonb_build_object('n', k, 'people', c, 'revenue', rv) order by k), '[]'::jsonb)
                from (select least(courses, 4) k, count(*) c, round(sum(amt)) rv from s group by 1) x)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_value(uuid) to authenticated;

-- Upgrades: also how many days the step took (average and middle)
create or replace function public.pk_upgrades(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as materialized (select * from private.pk_upgrade_sets(p_tenant)),
  days as (
    select y.pair, y.d - f.d dd from s y join s f on f.pair = y.pair and f.lead_id = y.lead_id and f.seg = 'from' where y.seg = 'yes'
  ),
  steps as (
    select step, count(distinct lead_id) people, round(sum(amt)) revenue
    from (select x.lead_id, private.pk_step(x.product, x.paid) step, x.amt from private.pk_buys(p_tenant) x) y
    where step is not null group by 1
  )
  select jsonb_build_object(
    'pairs', (select coalesce(jsonb_object_agg(x.pair, jsonb_build_object(
                 'from', c_from, 'yes', c_yes, 'no', c_no, 'revenue', rv,
                 'avg_days', (select round(avg(dd)) from days where days.pair = x.pair),
                 'median_days', (select round(percentile_cont(0.5) within group (order by dd)) from days where days.pair = x.pair))), '{}'::jsonb)
              from (select pair, count(*) filter (where seg = 'from') c_from, count(*) filter (where seg = 'yes') c_yes,
                           count(*) filter (where seg = 'no') c_no, round(coalesce(sum(amt) filter (where seg = 'yes'), 0)) rv
                    from s group by 1) x),
    'steps', (select coalesce(jsonb_object_agg(step, jsonb_build_object('people', people, 'revenue', revenue)), '{}'::jsonb) from steps)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_upgrades(uuid) to authenticated;

-- the people lists: the earlier kinds, plus free (a = month or 'all', b = group or via:<free course> or first:<paid course>),
-- mem (a = vip / diamond, b = group), value (a = bucket / courses / top, b = its key)
create or replace function private.pk_pick(p_tenant uuid, p_kind text, p_a text, p_b text)
returns table (lead_id uuid, d date, amt numeric, info text)
language plpgsql stable security definer set search_path to ''
as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if p_kind = 'batch' then
    return query select s.lead_id, s.d, s.amt, null::text from private.pk_batch_sets(p_tenant, split_part(p_a, '|', 1)) s
      where s.bkey = split_part(p_a, '|', 2) and s.seg = p_b;
  elsif p_kind = 'upgrade' then
    return query select s.lead_id, s.d, s.amt, null::text from private.pk_upgrade_sets(p_tenant) s where s.pair = p_a and s.seg = p_b;
  elsif p_kind = 'member' then
    return query select s.lead_id, s.d, s.amt, case when s.till is null then 'Lifetime' else 'Valid till ' || to_char(s.till, 'DD Mon YYYY') end
      from private.pk_member_sets(p_tenant) s where s.mkey = p_a and s.seg = p_b;
  elsif p_kind = 'leads' then
    return query select s.lead_id, s.d, s.amt, null::text from private.pk_lead_sets(p_tenant) s where (p_a = 'all' or s.m = p_a) and s.seg = p_b;
  elsif p_kind = 'free' then
    return query select s.lead_id, s.d, s.amt, concat_ws(' → ', s.free_product, s.first_course) from private.pk_free_sets(p_tenant) s
      where (p_a = 'all' or s.m = p_a)
        and case when p_b like 'via:%' then s.seg = 'all' and s.free_product = substr(p_b, 5)
                 when p_b like 'first:%' then s.seg = 'paid' and s.first_course = substr(p_b, 7)
                 else s.seg = p_b end;
  elsif p_kind = 'mem' then
    return query select s.lead_id, s.d, s.amt, null::text from private.pk_mem_sets(p_tenant, p_a) s where s.seg = p_b;
  elsif p_kind = 'value' then
    if p_a = 'top' then
      return query select * from (select s.lead_id, s.d, s.amt, s.courses || ' courses' from private.pk_value_sets(p_tenant) s order by s.amt desc limit coalesce(nullif(p_b, '')::int, 50)) t;
    else
      return query select s.lead_id, s.d, s.amt, s.courses || ' courses' from private.pk_value_sets(p_tenant) s
        where (p_a = 'bucket' and s.bucket = p_b) or (p_a = 'courses' and least(s.courses, 4)::text = p_b) or p_a = 'all';
    end if;
  elsif p_kind = 'growth' then
    return query
    with b as (select * from private.pk_buys(p_tenant) x where x.paid),
    fp as (select x.lead_id, min(x.d) fd from b x group by 1),
    cust as (select x.lead_id, sum(x.amt) amt, max(x.d) last_d from b x group by 1)
    select x.lead_id, max(x.d), sum(x.amt), null::text
    from b x join fp on fp.lead_id = x.lead_id
    where p_b in ('all', 'new', 'repeat') and (p_a = 'all' or to_char(x.d, 'YYYY-MM') = p_a)
    group by x.lead_id, fp.fd
    having p_b = 'all' or (p_b = 'new' and to_char(fp.fd, 'YYYY-MM') = p_a) or (p_b = 'repeat' and to_char(fp.fd, 'YYYY-MM') <> p_a)
    union all
    select * from (select c.lead_id, c.last_d, c.amt, null::text from cust c where p_b = 'top20' order by c.amt desc limit 20) t
    union all
    select c.lead_id, c.last_d, c.amt, null::text from cust c where p_b = 'dormant' and c.last_d < v_today - 180;
  elsif p_kind = 'course' then
    return query
    with b as (select * from private.pk_buys(p_tenant)),
    me as (select x.lead_id, min(x.d) d, sum(x.amt) amt, bool_or(x.paid) paid, count(*) n from b x where x.product = p_a group by 1),
    fp as (select x.lead_id, min(x.d) fd from b x where x.paid group by 1)
    select me.lead_id, me.d, me.amt, null::text from me left join fp on fp.lead_id = me.lead_id
      where p_b = 'all' or (p_b = 'paid' and me.paid) or (p_b = 'free' and not me.paid) or (p_b = 'repeat' and me.n > 1)
         or (p_b = 'new' and me.paid and fp.fd >= me.d)
         or (p_b = 'before' and exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d < me.d and x.product <> p_a))
         or (p_b = 'after' and exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d > me.d and x.product <> p_a))
    union all
    select me.lead_id, min(x.d), sum(x.amt), min(x.product) from me join b x on x.lead_id = me.lead_id and x.paid
      where (p_b like 'bought:%' and x.d < me.d and x.product = substr(p_b, 8)) or (p_b like 'then:%' and x.d > me.d and x.product = substr(p_b, 6))
      group by me.lead_id;
  end if;
end $$;
revoke all on function private.pk_pick(uuid, text, text, text) from public, anon, authenticated;
