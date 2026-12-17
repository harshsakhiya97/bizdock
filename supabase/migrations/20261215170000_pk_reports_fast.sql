-- Reports: faster batch groups (one pass per person, not a search per row); the people list reads only the list asked for;
-- "(Old Members)" free entries are not a step of the course ladder.

create or replace function private.pk_step(p_product text, p_paid boolean)
returns text
language sql immutable set search_path to ''
as $$
  select case
    when p_product ~* 'old members' then null
    when p_product ~* 'life ?time.*master' then 'mcc_life'
    when p_product ~* 'life ?time.*practitioner' then 'pcc_life'
    when p_product ~* 'master parenting coach' then 'master'
    when p_product ~* '(parenting|practitioner) coach certification' then 'coach'
    when p_product ~* 'diamond' then 'diamond'
    when p_product ~* 'coach bootcamp' and p_paid then 'bootcamp'
    when p_product ~* 'happy parenting club' and p_paid then 'vip'
  end
$$;

create or replace function private.pk_batch_sets(p_tenant uuid, p_prog text)
returns table (bkey text, lead_id uuid, seg text, d date, amt numeric)
language sql stable security definer set search_path to ''
as $$
  with b as materialized (select * from private.pk_buys(p_tenant)),
  pb as materialized (
    select x.bkey, x.lead_id, min(x.d) d, sum(x.amt) amt, bool_or(x.paid) paid
    from b x where x.prog = p_prog and x.bkey is not null group by 1, 2
  ),
  -- per person, once: first payment ever, first payment outside this program, last coach / Diamond / Lifetime step
  pp as (
    select x.lead_id,
           min(x.d) filter (where x.paid) fd,
           min(x.d) filter (where x.paid and x.prog is distinct from p_prog) other_d,
           max(x.d) filter (where private.pk_step(x.product, x.paid) in ('coach', 'master', 'diamond', 'mcc_life', 'pcc_life')) up_d
    from b x where x.lead_id in (select pb.lead_id from pb) group by 1
  ),
  keys as (select k.bkey, lag(k.bkey) over (order by k.bkey) prev from (select distinct pb.bkey from pb) k),
  firstin as (select pb.lead_id, min(pb.bkey) first_key from pb group by 1),
  pe as (
    select pb.*, k.prev,
           (q.lead_id is not null) in_prev,
           (fi.first_key < pb.bkey) in_older,
           coalesce(pp.other_d < pb.d, false) paid_other_before,
           (pp.other_d is not null) paid_other_ever,
           coalesce(pp.up_d >= pb.d, false) upgraded,
           (pb.paid and coalesce(pp.fd, pb.d) >= pb.d) is_new
    from pb
    join keys k on k.bkey = pb.bkey
    join firstin fi on fi.lead_id = pb.lead_id
    left join pp on pp.lead_id = pb.lead_id
    left join pb q on q.bkey = k.prev and q.lead_id = pb.lead_id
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
  left join pb r on r.bkey = k.bkey and r.lead_id = q.lead_id
  where r.lead_id is null
$$;
revoke all on function private.pk_batch_sets(uuid, text) from public, anon, authenticated;

create or replace function public.pk_batches(p_tenant uuid, p_prog text)
returns jsonb
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
declare r jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with s as materialized (select * from private.pk_batch_sets(p_tenant, p_prog)),
  c as (select s.bkey, s.seg, count(*) n from s group by 1, 2),
  agg as (
    select x.bkey, min(x.blabel) label, min(x.d) start_d, max(x.d) end_d, round(sum(x.amt)) revenue,
           count(*) filter (where x.paid) payments
    from private.pk_buys(p_tenant) x where x.prog = p_prog and x.bkey is not null group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', a.bkey, 'label', a.label, 'start', a.start_d, 'end', a.end_d, 'revenue', a.revenue, 'payments', a.payments
  ) || coalesce((select jsonb_object_agg(c.seg, c.n) from c where c.bkey = a.bkey), '{}'::jsonb) order by a.bkey), '[]'::jsonb) into r
  from agg a;
  return r;
end $$;
grant execute on function public.pk_batches(uuid, text) to authenticated;

-- the people of one list (only that list is worked out)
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

create or replace function public.pk_people(p_tenant uuid, p_kind text, p_a text, p_b text)
returns table (lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql stable security definer set search_path to '' set statement_timeout to '30s'
as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  select l.id, trim(concat_ws(' ', l.first_name, l.last_name)), l.phone, l.email, p.d, round(p.amt, 2), p.info
  from (select pk.lead_id, max(pk.d) d, sum(pk.amt) amt, min(pk.info) info from private.pk_pick(p_tenant, p_kind, p_a, p_b) pk group by pk.lead_id) p
  join public.leads l on l.id = p.lead_id
  order by p.d desc nulls last, p.amt desc;
end $$;
grant execute on function public.pk_people(uuid, text, text, text) to authenticated;
