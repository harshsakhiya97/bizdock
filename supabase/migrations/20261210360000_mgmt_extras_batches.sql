-- More report numbers, batch programs (Sampann Sadhana, 21 Days, Magic of Gratitude):
-- per batch: failed payments (tried, not bought), coupons, free, what single buyers paid (Pay What You Want buckets),
-- new people's lifetime spend, new people still in the latest batch, overlap with the other big program; loyal people (5+ / 10+ batches).
create or replace function private.mgmt_coupon(p_notes text)
returns text language sql immutable set search_path = '' as $$
  select substring(coalesce(p_notes, '') from '(?i)coupon(?: \(100% off\))? ([^ ·]+)')
$$;

-- one row per batch and participant, with the extra facts
create or replace function private.mgmt_bx_people(p_tenant uuid, p_prog text)
returns table (batch int, lead_id uuid, single_amt numeric, coupon text, is_new boolean, ltv numeric, stay boolean, overlap boolean, nbatches int)
language sql stable security definer set search_path = '' as $$
  with x as (select * from private.mgmt_batch_rows(p_tenant, p_prog)),
  part as (select x.batch, x.lead_id from x group by 1, 2),
  w as (select * from private.mgmt_batch_windows(p_tenant, p_prog)),
  pe as (select * from private.mgmt_people_prog(p_tenant, p_prog)),
  single as (
    select private.mgmt_batch_no(p_prog, pr.name) b, pu.lead_id, sum(pu.total_amount) amt, string_agg(private.mgmt_coupon(pu.notes), ', ') coupon
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and private.mgmt_batch_no(p_prog, pr.name) is not null and private.mgmt_prog_match(p_prog, pr.name, pr.course_group)
     group by 1, 2),
  spend as (
    select pu.lead_id, sum(pu.total_amount) s from public.purchases pu
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.lead_id is not null group by 1),
  latest as (select part.lead_id from part where part.batch = (select max(batch) from part)),
  other as (select distinct o.lead_id from private.mgmt_batch_rows(p_tenant, case when p_prog = 'ss' then 'mog' else 'ss' end) o),
  nb as (select part.lead_id, count(*)::int n from part group by 1)
  select part.batch, part.lead_id, s.amt, nullif(s.coupon, ''), coalesce(pe.first_date >= w.open_d, false), coalesce(sp.s, 0),
         part.lead_id in (select latest.lead_id from latest), part.lead_id in (select other.lead_id from other), nb.n
    from part left join single s on s.b = part.batch and s.lead_id = part.lead_id left join w on w.batch = part.batch
    left join pe on pe.lead_id = part.lead_id left join spend sp on sp.lead_id = part.lead_id left join nb on nb.lead_id = part.lead_id
$$;
revoke all on function private.mgmt_bx_people(uuid, text) from public, anon, authenticated;

-- tried to buy a batch (TagMango checkout) but did not buy it and is not in the batch
create or replace function private.mgmt_bx_failed(p_tenant uuid, p_prog text)
returns table (batch int, lead_id uuid, d date, amount numeric)
language sql stable security definer set search_path = '' as $$
  with part as (select x.batch, x.lead_id from private.mgmt_batch_rows(p_tenant, p_prog) x group by 1, 2)
  select private.mgmt_batch_no(p_prog, pr.name), c.lead_id, max((c.attempted_at at time zone 'Asia/Kolkata')::date), max(c.amount)
    from public.course_checkouts c join public.products pr on pr.id = c.product_id
   where c.tenant_id = p_tenant and c.lead_id is not null and private.mgmt_batch_no(p_prog, pr.name) is not null and private.mgmt_prog_match(p_prog, pr.name, pr.course_group)
     and not exists (select 1 from part where part.batch = private.mgmt_batch_no(p_prog, pr.name) and part.lead_id = c.lead_id)
   group by 1, 2
$$;
revoke all on function private.mgmt_bx_failed(uuid, text) from public, anon, authenticated;

create or replace function public.mgmt_x_batches(p_tenant uuid, p_prog text)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with p as (select * from private.mgmt_bx_people(p_tenant, p_prog)),
  f as (select * from private.mgmt_bx_failed(p_tenant, p_prog)),
  pl as (select distinct p.lead_id, p.nbatches from p)
  select jsonb_build_object(
    'loyal5', (select count(*) from pl where nbatches >= 5), 'loyal10', (select count(*) from pl where nbatches >= 10),
    'batches', coalesce((select jsonb_agg(jsonb_build_object(
        'batch', b.batch,
        'failed', (select count(*) from f where f.batch = b.batch),
        'coupons', (select count(*) from p where p.batch = b.batch and p.coupon is not null),
        'codes', (select string_agg(z.c || ' ' || z.n, ', ' order by z.n desc) from (select p.coupon c, count(*) n from p where p.batch = b.batch and p.coupon is not null group by 1 order by 2 desc limit 3) z),
        'paid', (select count(*) from p where p.batch = b.batch and p.single_amt > 0),
        'free', (select count(*) from p where p.batch = b.batch and p.single_amt = 0),
        'b1', (select count(*) from p where p.batch = b.batch and p.single_amt > 0 and p.single_amt < 100),
        'b2', (select count(*) from p where p.batch = b.batch and p.single_amt >= 100 and p.single_amt < 500),
        'b3', (select count(*) from p where p.batch = b.batch and p.single_amt >= 500),
        'new', (select count(*) from p where p.batch = b.batch and p.is_new),
        'new_ltv', (select coalesce(sum(p.ltv), 0) from p where p.batch = b.batch and p.is_new),
        'stay', (select count(*) from p where p.batch = b.batch and p.is_new and p.stay),
        'overlap', (select count(*) from p where p.batch = b.batch and p.overlap)
      ) order by b.batch) from (select distinct p.batch from p) b), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_batches(uuid, text) from public, anon;
grant execute on function public.mgmt_x_batches(uuid, text) to authenticated;

-- "still with us" = in the latest closed batch; top coupon codes leave out TagMango's one-time (UUID) codes
do $$
declare d text;
begin
  d := pg_get_functiondef('private.mgmt_bx_people(uuid,text)'::regprocedure);
  d := replace(d, $q$latest as (select part.lead_id from part where part.batch = (select max(batch) from part)),$q$,
                  $q$latest as (select part.lead_id from part where part.batch = coalesce((select max(w2.batch) from private.mgmt_batch_windows(p_tenant, p_prog) w2 where w2.close_d is not null), (select max(batch) from part))),$q$);
  if position('w2.close_d is not null' in d) = 0 then raise exception 'bx_people: text not found'; end if;
  execute d;
  d := pg_get_functiondef('public.mgmt_x_batches(uuid,text)'::regprocedure);
  d := replace(d, $q$from p where p.batch = b.batch and p.coupon is not null group by 1 order by 2 desc limit 3) z),$q$,
                  $q$from p where p.batch = b.batch and p.coupon is not null and p.coupon !~* '^[0-9a-f]{8}-[0-9a-f]{4}-' group by 1 order by 2 desc limit 3) z),
        'latest', (select max(w2.batch) from private.mgmt_batch_windows(p_tenant, p_prog) w2 where w2.close_d is not null),$q$);
  if position('''latest''' in d) = 0 then raise exception 'x_batches: text not found'; end if;
  execute d;
end $$;
