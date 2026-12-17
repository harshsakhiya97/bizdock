-- Reports (Overview → Reports) for course workspaces, Parikshit Sir first: batch programs (Coach Bootcamp, AshtLaxmi
-- Challenge), Upgrades, Course by course, Expired & Renewals, New vs Repeat, Leads → Students; the people behind every number.
-- Only adds functions; reads data, never changes it. Revenue Report: first month with money (for the month picker).

-- every purchase, with its program and batch (Coach Bootcamp "(Batch-NN)", AshtLaxmi "Batch N", AshtLaxmi 28-Days by month)
create or replace function private.pk_buys(p_tenant uuid)
returns table (lead_id uuid, product text, d date, amt numeric, paid boolean, prog text, bkey text, blabel text)
language sql stable security definer set search_path to ''
as $$
  select pu.lead_id, c.nm, pu.purchase_date, coalesce(pu.paid_amount, 0), coalesce(pu.paid_amount, 0) > 0, c.prog,
         case when c.prog is null then null
              when c.bno is not null then 'B' || lpad(c.bno::text, 3, '0')
              when c.prog = 'ashtlaxmi' and c.nm ~* '28' then 'M' || to_char(pu.purchase_date, 'YYYY-MM') end,
         case when c.prog is null then null
              when c.bno is not null then 'Batch ' || c.bno
              when c.prog = 'ashtlaxmi' and c.nm ~* '28' then '28-Days ' || to_char(pu.purchase_date, 'Mon YY') end
  from public.purchases pu
  left join public.products pr on pr.id = pu.product_id
  cross join lateral (
    select coalesce(nullif(trim(pr.name), ''), nullif(trim(pu.name), ''), 'Other') nm
  ) n0
  cross join lateral (
    select n0.nm,
           case when n0.nm ~* 'coach bootcamp' then 'bootcamp' when n0.nm ~* 'ashtlaxmi' then 'ashtlaxmi' end prog,
           (substring(lower(n0.nm) from 'batch[- ]*([0-9]+)'))::int bno
  ) c
  where pu.tenant_id = p_tenant and pu.lead_id is not null and pu.purchase_date is not null
    and coalesce(pu.status, '') not in ('failed', 'refunded', 'cancelled')
$$;
revoke all on function private.pk_buys(uuid) from public, anon, authenticated;

-- the steps of the course ladder a purchase stands for (bootcamp and VIP count when paid; the others with any entry)
create or replace function private.pk_step(p_product text, p_paid boolean)
returns text
language sql immutable set search_path to ''
as $$
  select case
    when p_product ~* 'life ?time.*master' then 'mcc_life'
    when p_product ~* 'life ?time.*practitioner' then 'pcc_life'
    when p_product ~* 'master parenting coach' then 'master'
    when p_product ~* '(parenting|practitioner) coach certification' then 'coach'
    when p_product ~* 'diamond' then 'diamond'
    when p_product ~* 'coach bootcamp' and p_paid then 'bootcamp'
    when p_product ~* 'happy parenting club' and p_paid then 'vip'
  end
$$;

-- each person of each batch of a program, by group:
-- all, paid, free, new (first payment ever), continued (in the batch before), back (an older batch, not the one before),
-- other (first time in this program, paid for something else before), left (in the batch before, not in this one),
-- only (never paid for anything outside this program), upgraded (paid later for a coach course, Diamond or Lifetime)
create or replace function private.pk_batch_sets(p_tenant uuid, p_prog text)
returns table (bkey text, lead_id uuid, seg text, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  with b as (select * from private.pk_buys(p_tenant)),
  pb as (
    select x.bkey, x.lead_id, min(x.d) d, sum(x.amt) amt, bool_or(x.paid) paid
    from b x where x.prog = p_prog and x.bkey is not null group by 1, 2
  ),
  keys as (select k.bkey, lag(k.bkey) over (order by k.bkey) prev from (select distinct pb.bkey from pb) k),
  fp as (select x.lead_id, min(x.d) fd from b x where x.paid group by 1),
  pe as (
    select pb.*, k.prev,
           exists (select 1 from pb q where q.bkey = k.prev and q.lead_id = pb.lead_id) in_prev,
           exists (select 1 from pb q where q.bkey < pb.bkey and q.lead_id = pb.lead_id) in_older,
           exists (select 1 from b x where x.lead_id = pb.lead_id and x.paid and x.d < pb.d and x.prog is distinct from p_prog) paid_other_before,
           exists (select 1 from b x where x.lead_id = pb.lead_id and x.paid and x.prog is distinct from p_prog) paid_other_ever,
           exists (select 1 from b x where x.lead_id = pb.lead_id and x.d >= pb.d and private.pk_step(x.product, x.paid) in ('coach', 'master', 'diamond', 'mcc_life', 'pcc_life')) upgraded,
           (pb.paid and coalesce((select f.fd from fp f where f.lead_id = pb.lead_id), pb.d) >= pb.d) is_new
    from pb join keys k on k.bkey = pb.bkey
  )
  select bkey, lead_id, 'all', d, amt from pe
  union all select bkey, lead_id, case when paid then 'paid' else 'free' end, d, amt from pe
  union all select bkey, lead_id, 'new', d, amt from pe where is_new
  union all select bkey, lead_id, 'continued', d, amt from pe where in_prev
  union all select bkey, lead_id, 'back', d, amt from pe where not in_prev and in_older
  union all select bkey, lead_id, 'other', d, amt from pe where not in_older and paid_other_before
  union all select bkey, lead_id, 'only', d, amt from pe where paid and not paid_other_ever
  union all select bkey, lead_id, 'upgraded', d, amt from pe where upgraded
  union all
  select k.bkey, q.lead_id, 'left', q.d, q.amt
  from keys k join pb q on q.bkey = k.prev
  where not exists (select 1 from pb r where r.bkey = k.bkey and r.lead_id = q.lead_id)
$$;
revoke all on function private.pk_batch_sets(uuid, text) from public, anon, authenticated;

-- a batch program: every batch with its numbers (oldest first)
create or replace function public.pk_batches(p_tenant uuid, p_prog text)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as (select * from private.pk_batch_sets(p_tenant, p_prog)),
  b as (select * from private.pk_buys(p_tenant) x where x.prog = p_prog and x.bkey is not null),
  agg as (
    select x.bkey, min(x.blabel) label, min(x.d) start_d, max(x.d) end_d, round(sum(x.amt)) revenue,
           count(*) filter (where x.paid) payments
    from b x group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', a.bkey, 'label', a.label, 'start', a.start_d, 'end', a.end_d, 'revenue', a.revenue, 'payments', a.payments,
    'all', (select count(*) from s where s.bkey = a.bkey and s.seg = 'all'),
    'paid', (select count(*) from s where s.bkey = a.bkey and s.seg = 'paid'),
    'free', (select count(*) from s where s.bkey = a.bkey and s.seg = 'free'),
    'new', (select count(*) from s where s.bkey = a.bkey and s.seg = 'new'),
    'continued', (select count(*) from s where s.bkey = a.bkey and s.seg = 'continued'),
    'back', (select count(*) from s where s.bkey = a.bkey and s.seg = 'back'),
    'other', (select count(*) from s where s.bkey = a.bkey and s.seg = 'other'),
    'left', (select count(*) from s where s.bkey = a.bkey and s.seg = 'left'),
    'only', (select count(*) from s where s.bkey = a.bkey and s.seg = 'only'),
    'upgraded', (select count(*) from s where s.bkey = a.bkey and s.seg = 'upgraded')
  ) order by a.bkey), '[]'::jsonb) into r
  from agg a;
  return r;
end $$;
grant execute on function public.pk_batches(uuid, text) to authenticated;

-- every course with its numbers (for the course picker)
create or replace function public.pk_products(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('name', product, 'people', people, 'paid', paid, 'revenue', revenue, 'last', last_d) order by revenue desc, people desc), '[]'::jsonb) into r
  from (
    select x.product, count(distinct x.lead_id) people, count(distinct x.lead_id) filter (where x.paid) paid, round(sum(x.amt)) revenue, max(x.d) last_d
    from private.pk_buys(p_tenant) x group by 1
  ) p;
  return r;
end $$;
grant execute on function public.pk_products(uuid) to authenticated;

-- one course: its numbers, month by month, and what its people bought before and after
create or replace function public.pk_course(p_tenant uuid, p_product text)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with b as (select * from private.pk_buys(p_tenant)),
  me as (select x.lead_id, min(x.d) d, sum(x.amt) amt, bool_or(x.paid) paid, count(*) n from b x where x.product = p_product group by 1),
  fp as (select x.lead_id, min(x.d) fd from b x where x.paid group by 1),
  before_ as (
    select x.product, count(distinct x.lead_id) c from me join b x on x.lead_id = me.lead_id and x.paid and x.d < me.d and x.product <> p_product group by 1
  ),
  after_ as (
    select x.product, count(distinct x.lead_id) c, round(sum(x.amt)) a from me join b x on x.lead_id = me.lead_id and x.paid and x.d > me.d and x.product <> p_product group by 1
  )
  select jsonb_build_object(
    'name', p_product,
    'people', (select count(*) from me),
    'paid', (select count(*) from me where paid),
    'free', (select count(*) from me where not paid),
    'revenue', (select round(coalesce(sum(amt), 0)) from me),
    'payments', (select count(*) from b x where x.product = p_product and x.paid),
    'first', (select min(d) from me),
    'last', (select max(x.d) from b x where x.product = p_product),
    'new', (select count(*) from me join fp on fp.lead_id = me.lead_id where me.paid and fp.fd >= me.d),
    'repeat', (select count(*) from me where n > 1),
    'bought_before', (select count(*) from me where exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d < me.d and x.product <> p_product)),
    'bought_after', (select count(*) from me where exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d > me.d and x.product <> p_product)),
    'after_revenue', (select coalesce(sum(a), 0) from after_),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', m, 'paid', p, 'free', f, 'revenue', rv) order by m), '[]'::jsonb)
               from (select to_char(x.d, 'YYYY-MM') m, count(distinct x.lead_id) filter (where x.paid) p,
                            count(distinct x.lead_id) filter (where not x.paid) f, round(sum(x.amt)) rv
                     from b x where x.product = p_product group by 1) mm),
    'before', (select coalesce(jsonb_agg(jsonb_build_object('name', product, 'count', c) order by c desc), '[]'::jsonb) from (select * from before_ order by c desc limit 8) t),
    'after', (select coalesce(jsonb_agg(jsonb_build_object('name', product, 'count', c, 'revenue', a) order by c desc), '[]'::jsonb) from (select * from after_ order by c desc limit 8) t)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_course(uuid, text) to authenticated;

-- the course ladder: from one step to the next, how many went on
create or replace function private.pk_upgrade_sets(p_tenant uuid)
returns table (pair text, lead_id uuid, seg text, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  with s as (
    select x.lead_id, private.pk_step(x.product, x.paid) step, x.d, x.amt from private.pk_buys(p_tenant) x
  ),
  st as (select lead_id, step, min(d) d, sum(amt) amt from s where step is not null group by 1, 2),
  pairs(pair, f, t) as (values
    ('bootcamp>coach', 'bootcamp', 'coach'), ('coach>master', 'coach', 'master'), ('master>mcc_life', 'master', 'mcc_life'),
    ('coach>pcc_life', 'coach', 'pcc_life'), ('vip>diamond', 'vip', 'diamond'), ('diamond>master', 'diamond', 'master')
  )
  select p.pair, a.lead_id, 'from', a.d, a.amt from pairs p join st a on a.step = p.f
  union all
  select p.pair, a.lead_id, case when b.lead_id is not null then 'yes' else 'no' end, coalesce(b.d, a.d), coalesce(b.amt, 0)
  from pairs p join st a on a.step = p.f
  left join st b on b.lead_id = a.lead_id and b.step = p.t and b.d >= a.d
$$;
revoke all on function private.pk_upgrade_sets(uuid) from public, anon, authenticated;

create or replace function public.pk_upgrades(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as (select * from private.pk_upgrade_sets(p_tenant)),
  steps as (
    select step, count(distinct lead_id) people, round(sum(amt)) revenue
    from (select x.lead_id, private.pk_step(x.product, x.paid) step, x.amt from private.pk_buys(p_tenant) x) y
    where step is not null group by 1
  )
  select jsonb_build_object(
    'pairs', (select coalesce(jsonb_object_agg(pair, jsonb_build_object(
                 'from', c_from, 'yes', c_yes, 'no', c_no, 'revenue', rv)), '{}'::jsonb)
              from (select pair, count(*) filter (where seg = 'from') c_from, count(*) filter (where seg = 'yes') c_yes,
                           count(*) filter (where seg = 'no') c_no, round(coalesce(sum(amt) filter (where seg = 'yes'), 0)) rv
                    from s group by 1) x),
    'steps', (select coalesce(jsonb_object_agg(step, jsonb_build_object('people', people, 'revenue', revenue)), '{}'::jsonb) from steps)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_upgrades(uuid) to authenticated;

-- memberships: who is active, whose ends soon, who ended without coming back, who renewed
-- (Diamond, VIP, Coach certification, Master: 12 months from the last purchase; AshtLaxmi 28-Days: 1 month)
create or replace function private.pk_member_sets(p_tenant uuid)
returns table (mkey text, lead_id uuid, seg text, d date, amt numeric, till date)
language sql stable security definer set search_path to ''
as $$
  with b as (
    select x.lead_id, x.d, x.amt,
           case when x.product ~* 'life ?time' then 'lifetime'
                when x.product ~* 'diamond' then 'diamond'
                when x.product ~* 'happy parenting club' and x.paid then 'vip'
                when x.product ~* 'master parenting coach' then 'master'
                when x.product ~* '(parenting|practitioner) coach certification' then 'coach'
                when x.product ~* 'ashtlaxmi' and x.product ~* '28' and x.paid then 'ashtlaxmi' end mkey
    from private.pk_buys(p_tenant) x
  ),
  m as (
    select mkey, lead_id, min(d) first_d, max(d) last_d, sum(amt) amt,
           count(distinct case when mkey = 'ashtlaxmi' then to_char(d, 'YYYY-MM') else d::text end) times,
           case when mkey = 'ashtlaxmi' then 1 else 12 end months
    from b where mkey is not null group by 1, 2
  ),
  v as (
    select m.*, case when mkey = 'lifetime' then null else (last_d + make_interval(months => months))::date end till,
           (now() at time zone 'Asia/Kolkata')::date today,
           -- renewed: bought again near the end (12-month: after 10 months; monthly: another month)
           case when mkey = 'ashtlaxmi' then times > 1
                when mkey = 'lifetime' then false
                else last_d >= (first_d + interval '10 months')::date end renewed
    from m
  )
  select mkey, lead_id, 'all', first_d, amt, till from v
  union all select mkey, lead_id, 'active', last_d, amt, till from v where till is null or till >= today
  union all select mkey, lead_id, 'soon', last_d, amt, till from v
    where till >= today and till <= today + case when mkey = 'ashtlaxmi' then 7 else 60 end
  union all select mkey, lead_id, 'expired', last_d, amt, till from v where till < today
  union all select mkey, lead_id, 'renewed', last_d, amt, till from v where renewed
$$;
revoke all on function private.pk_member_sets(uuid) from public, anon, authenticated;

create or replace function public.pk_expiry(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select coalesce(jsonb_object_agg(mkey, j), '{}'::jsonb) into r
  from (
    select mkey, jsonb_build_object(
      'all', count(*) filter (where seg = 'all'), 'active', count(*) filter (where seg = 'active'),
      'soon', count(*) filter (where seg = 'soon'), 'expired', count(*) filter (where seg = 'expired'),
      'renewed', count(*) filter (where seg = 'renewed'),
      'revenue', round(coalesce(sum(amt) filter (where seg = 'all'), 0)),
      'next_end', min(till) filter (where seg = 'active')
    ) j
    from private.pk_member_sets(p_tenant) group by mkey
  ) x;
  return r;
end $$;
grant execute on function public.pk_expiry(uuid) to authenticated;

-- month by month: paying buyers, new (first payment ever that month) and repeat
create or replace function public.pk_growth(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with b as (select * from private.pk_buys(p_tenant) x where x.paid),
  fp as (select lead_id, min(d) fd from b group by 1),
  mon as (
    select to_char(b.d, 'YYYY-MM') m, b.lead_id, sum(b.amt) amt, bool_or(to_char(fp.fd, 'YYYY-MM') = to_char(b.d, 'YYYY-MM')) is_new
    from b join fp using (lead_id) group by 1, 2
  ),
  cust as (select lead_id, sum(amt) amt, max(d) last_d from b group by 1)
  select jsonb_build_object(
    'months', (select coalesce(jsonb_agg(jsonb_build_object('m', m, 'people', p, 'new', nw, 'repeat', p - nw, 'revenue', rv, 'new_revenue', nrv) order by m), '[]'::jsonb)
               from (select m, count(*) p, count(*) filter (where is_new) nw, round(sum(amt)) rv, round(coalesce(sum(amt) filter (where is_new), 0)) nrv from mon group by m) x),
    'customers', (select count(*) from cust),
    'repeaters', (select count(*) from (select lead_id from mon group by 1 having count(*) > 1) x),
    'all_rs', (select round(coalesce(sum(amt), 0)) from cust),
    'top20_rs', (select round(coalesce(sum(amt), 0)) from (select amt from cust order by amt desc limit 20) x),
    'dormant', (select count(*) from cust where last_d < (now() at time zone 'Asia/Kolkata')::date - 180)
  ) into r;
  return r;
end $$;
grant execute on function public.pk_growth(uuid) to authenticated;

-- leads → students, by the month we first saw them (lead added, or their first purchase if earlier)
create or replace function private.pk_lead_sets(p_tenant uuid)
returns table (m text, lead_id uuid, seg text, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  with b as (select * from private.pk_buys(p_tenant)),
  pl as (select lead_id, min(d) first_any, min(d) filter (where paid) first_paid, sum(amt) amt from b group by 1),
  l as (
    select l.id lead_id, least((l.created_at at time zone 'Asia/Kolkata')::date, pl.first_any) seen, pl.first_paid, pl.first_any, coalesce(pl.amt, 0) amt
    from public.leads l left join pl on pl.lead_id = l.id
    where l.tenant_id = p_tenant and not coalesce(l.is_archived, false)
  )
  select to_char(seen, 'YYYY-MM'), lead_id, 'leads', seen, amt from l
  union all select to_char(seen, 'YYYY-MM'), lead_id, 'paid', first_paid, amt from l where first_paid is not null
  union all select to_char(seen, 'YYYY-MM'), lead_id, 'paid30', first_paid, amt from l where first_paid <= seen + 30
  union all select to_char(seen, 'YYYY-MM'), lead_id, 'free', first_any, 0 from l where first_any is not null and first_paid is null
  union all select to_char(seen, 'YYYY-MM'), lead_id, 'none', seen, 0 from l where first_any is null
$$;
revoke all on function private.pk_lead_sets(uuid) from public, anon, authenticated;

create or replace function public.pk_leads(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('m', m, 'leads', a, 'paid', p, 'paid30', p30, 'free', f, 'none', nn, 'revenue', rv) order by m), '[]'::jsonb) into r
  from (
    select m, count(*) filter (where seg = 'leads') a, count(*) filter (where seg = 'paid') p, count(*) filter (where seg = 'paid30') p30,
           count(*) filter (where seg = 'free') f, count(*) filter (where seg = 'none') nn, round(coalesce(sum(amt) filter (where seg = 'paid'), 0)) rv
    from private.pk_lead_sets(p_tenant) where m is not null group by m
  ) x;
  return r;
end $$;
grant execute on function public.pk_leads(uuid) to authenticated;

-- the people behind a number of these reports
-- p_kind: batch (a = prog|batch, b = group) · course (a = course, b = all|paid|free|new|repeat|before|after|bought:<course>|then:<course>)
--         upgrade (a = from>to, b = from|yes|no) · member (a = membership, b = all|active|soon|expired|renewed)
--         growth (a = YYYY-MM or 'all', b = all|new|repeat|top20|dormant) · leads (a = YYYY-MM or 'all', b = leads|paid|paid30|free|none)
create or replace function public.pk_people(p_tenant uuid, p_kind text, p_a text, p_b text)
returns table (lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  with pick as (
    select s.lead_id, s.d, s.amt, null::text info from private.pk_batch_sets(p_tenant, split_part(p_a, '|', 1)) s
      where p_kind = 'batch' and s.bkey = split_part(p_a, '|', 2) and s.seg = p_b
    union all
    select s.lead_id, s.d, s.amt, null from private.pk_upgrade_sets(p_tenant) s where p_kind = 'upgrade' and s.pair = p_a and s.seg = p_b
    union all
    select s.lead_id, s.d, s.amt, case when s.till is null then 'Lifetime' else 'Valid till ' || to_char(s.till, 'DD Mon YYYY') end
      from private.pk_member_sets(p_tenant) s where p_kind = 'member' and s.mkey = p_a and s.seg = p_b
    union all
    select s.lead_id, s.d, s.amt, null from private.pk_lead_sets(p_tenant) s where p_kind = 'leads' and (p_a = 'all' or s.m = p_a) and s.seg = p_b
    union all
    -- growth
    select g.lead_id, g.d, g.amt, null from (
      with b as (select * from private.pk_buys(p_tenant) x where x.paid and p_kind = 'growth'),
      fp as (select x.lead_id, min(x.d) fd from b x group by 1),
      cust as (select x.lead_id, sum(x.amt) amt, max(x.d) last_d from b x group by 1)
      select x.lead_id, max(x.d) d, sum(x.amt) amt
      from b x join fp on fp.lead_id = x.lead_id
      where p_b in ('all', 'new', 'repeat') and (p_a = 'all' or to_char(x.d, 'YYYY-MM') = p_a)
      group by x.lead_id, fp.fd
      having p_b = 'all' or (p_b = 'new' and to_char(fp.fd, 'YYYY-MM') = p_a) or (p_b = 'repeat' and to_char(fp.fd, 'YYYY-MM') <> p_a)
      union all
      select * from (select c.lead_id, c.last_d, c.amt from cust c where p_b = 'top20' order by c.amt desc limit 20) t
      union all
      select c.lead_id, c.last_d, c.amt from cust c where p_b = 'dormant' and c.last_d < (now() at time zone 'Asia/Kolkata')::date - 180
    ) g
    union all
    -- one course
    select c.lead_id, c.d, c.amt, c.info from (
      with b as (select * from private.pk_buys(p_tenant) x where p_kind = 'course'),
      me as (select x.lead_id, min(x.d) d, sum(x.amt) amt, bool_or(x.paid) paid, count(*) n from b x where x.product = p_a group by 1),
      fp as (select x.lead_id, min(x.d) fd from b x where x.paid group by 1)
      select me.lead_id, me.d, me.amt, null::text info from me left join fp on fp.lead_id = me.lead_id
        where p_b = 'all' or (p_b = 'paid' and me.paid) or (p_b = 'free' and not me.paid) or (p_b = 'repeat' and me.n > 1)
           or (p_b = 'new' and me.paid and fp.fd >= me.d)
           or (p_b = 'before' and exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d < me.d and x.product <> p_a))
           or (p_b = 'after' and exists (select 1 from b x where x.lead_id = me.lead_id and x.paid and x.d > me.d and x.product <> p_a))
      union all
      select me.lead_id, min(x.d), sum(x.amt), min(x.product) from me join b x on x.lead_id = me.lead_id and x.paid
        where (p_b like 'bought:%' and x.d < me.d and x.product = substr(p_b, 8)) or (p_b like 'then:%' and x.d > me.d and x.product = substr(p_b, 6))
        group by me.lead_id
    ) c
  )
  select l.id, trim(concat_ws(' ', l.first_name, l.last_name)), l.phone, l.email, p.d, round(p.amt, 2), p.info
  from (select pk.lead_id, max(pk.d) d, sum(pk.amt) amt, min(pk.info) info from pick pk group by pk.lead_id) p
  join public.leads l on l.id = p.lead_id
  order by p.d desc nulls last, p.amt desc;
end $$;
grant execute on function public.pk_people(uuid, text, text, text) to authenticated;

-- Revenue Report: the first day money came in (the month picker starts there)
create or replace function public.rev_first_day(p_tenant uuid)
returns date
language plpgsql stable security definer set search_path to ''
as $$
declare v date;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select min(d) into v from private.rev_rows(p_tenant, '2000-01-01', (now() at time zone 'Asia/Kolkata')::date);
  return v;
end $$;
grant execute on function public.rev_first_day(uuid) to authenticated;
