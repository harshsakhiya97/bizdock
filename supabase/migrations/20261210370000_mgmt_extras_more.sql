-- More report numbers: MAA, Inner Circle, Expired & Renewals, New vs Repeat, Vision Board (products), course groups; and a Leads -> Customers report.
-- Same purchase rules as the other reports. Only adds functions.

-- the real course purchases (active, course, not revoked, not TagMango's free included services)
create or replace function private.mgmt_real(p_tenant uuid)
returns table (id uuid, lead_id uuid, product_id uuid, name text, course_group text, d date, amount numeric, coupon text)
language sql stable security definer set search_path = '' as $$
  select pu.id, pu.lead_id, pu.product_id, pr.name, pr.course_group, pu.purchase_date, coalesce(pu.total_amount, 0), private.mgmt_coupon(pu.notes)
    from public.purchases pu join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
     and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.lead_id is not null
$$;
revoke all on function private.mgmt_real(uuid) from public, anon, authenticated;

-- ===== MAA: Academy purchases, first (new) or later (renewal); renewal money coming
create or replace function private.mgmt_maa_purch(p_tenant uuid)
returns table (lead_id uuid, d date, amount numeric, is_first boolean)
language sql stable security definer set search_path = '' as $$
  select r.lead_id, r.d, r.amount, row_number() over (partition by r.lead_id order by r.d, r.id) = 1
    from private.mgmt_real(p_tenant) r where r.course_group = 'Academy'
$$;
revoke all on function private.mgmt_maa_purch(uuid) from public, anon, authenticated;

create or replace function public.mgmt_x_maa(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with p as (select * from private.mgmt_maa_purch(p_tenant)),
  lastp as (select distinct on (p.lead_id) p.lead_id, p.amount from p order by p.lead_id, p.d desc),
  m as (select x.lead_id, x.valid_till, lastp.amount from private.mgmt_maa_members(p_tenant) x join lastp on lastp.lead_id = x.lead_id)
  select jsonb_build_object(
    'due30', (select count(*) from m where valid_till between current_date and current_date + 30),
    'due30_rs', (select coalesce(sum(amount), 0) from m where valid_till between current_date and current_date + 30),
    'due90', (select count(*) from m where valid_till between current_date and current_date + 90),
    'due90_rs', (select coalesce(sum(amount), 0) from m where valid_till between current_date and current_date + 90),
    'months', coalesce((select jsonb_agg(jsonb_build_object('m', to_char(z.m, 'YYYY-MM'), 'new_n', z.new_n, 'new_rs', z.new_rs, 'ren_n', z.ren_n, 'ren_rs', z.ren_rs) order by z.m) from (
        select date_trunc('month', p.d)::date m, count(*) filter (where p.is_first) new_n, coalesce(sum(p.amount) filter (where p.is_first), 0) new_rs,
               count(*) filter (where not p.is_first) ren_n, coalesce(sum(p.amount) filter (where not p.is_first), 0) ren_rs
          from p group by 1) z), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_maa(uuid) from public, anon;
grant execute on function public.mgmt_x_maa(uuid) to authenticated;

-- ===== Inner Circle: how old the pending money is (no due dates are recorded), collection by joining month is on the page already
create or replace function public.mgmt_x_ic(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with m as (select x.lead_id, x.joined, x.billed - x.paid pending from private.mgmt_ic_members(p_tenant) x where x.billed > x.paid)
  select jsonb_build_object(
    'a1', (select count(*) from m where current_date - joined <= 30), 'a1_rs', (select coalesce(sum(pending), 0) from m where current_date - joined <= 30),
    'a2', (select count(*) from m where current_date - joined between 31 and 90), 'a2_rs', (select coalesce(sum(pending), 0) from m where current_date - joined between 31 and 90),
    'a3', (select count(*) from m where current_date - joined between 91 and 180), 'a3_rs', (select coalesce(sum(pending), 0) from m where current_date - joined between 91 and 180),
    'a4', (select count(*) from m where current_date - joined > 180), 'a4_rs', (select coalesce(sum(pending), 0) from m where current_date - joined > 180))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_ic(uuid) from public, anon;
grant execute on function public.mgmt_x_ic(uuid) to authenticated;

-- ===== Expired & Renewals: the money of memberships ending soon; renewal rate month by month
create or replace function private.mgmt_renew_value(p_tenant uuid)
returns table (prog text, lead_id uuid, ends date, value numeric)
language sql stable security definer set search_path = '' as $$
  with ssv as (
    select s.lead_id, s.end_date, max(coalesce(nullif(s.amount, 0), sp.price, 0)) v
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.series_group = 'Sampann Sadhana' and s.cancelled_at is null group by 1, 2),
  maap as (select distinct on (p.lead_id) p.lead_id, p.amount from private.mgmt_maa_purch(p_tenant) p order by p.lead_id, p.d desc),
  icv as (
    select distinct on (s.lead_id) s.lead_id, coalesce(nullif(s.amount, 0), sp.price, 0) v
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.name ilike 'Inner Circle%' and s.cancelled_at is null order by s.lead_id, s.end_date desc),
  icp as (select distinct on (r.lead_id) r.lead_id, r.amount from private.mgmt_real(p_tenant) r where r.course_group = 'Inner Circle' order by r.lead_id, r.d desc)
  select rr.prog, rr.lead_id, rr.ends,
         case when rr.prog in ('ss6', 'ss1') then (select ssv.v from ssv where ssv.lead_id = rr.lead_id and ssv.end_date = rr.ends limit 1)
              when rr.prog = 'maa' then (select maap.amount from maap where maap.lead_id = rr.lead_id)
              else coalesce((select icv.v from icv where icv.lead_id = rr.lead_id), (select icp.amount from icp where icp.lead_id = rr.lead_id)) end
    from private.mgmt_renew_rows(p_tenant) rr where rr.ends >= current_date
$$;
revoke all on function private.mgmt_renew_value(uuid) from public, anon, authenticated;

-- one row per membership term that reached its end (Sampann Sadhana editions: ended, came back or not;
-- MAA / Inner Circle: the first 12 months ended, renewed or not), by month
create or replace function private.mgmt_renew_trend(p_tenant uuid)
returns table (prog text, lead_id uuid, m date, ok boolean)
language sql stable security definer set search_path = '' as $$
  select 'ss', rr.lead_id, date_trunc('month', rr.ends)::date, rr.came_back from private.mgmt_renew_rows(p_tenant) rr
   where rr.prog in ('ss6', 'ss1') and rr.ends < current_date
  union all
  select 'maa', x.lead_id, date_trunc('month', x.joined + interval '12 months')::date, x.terms > 1 from private.mgmt_maa_members(p_tenant) x
   where x.joined + interval '12 months' <= current_date
  union all
  select 'ic', x.lead_id, date_trunc('month', x.joined + interval '12 months')::date, x.terms > 1 from private.mgmt_ic_members(p_tenant) x
   where x.joined + interval '12 months' <= current_date
$$;
revoke all on function private.mgmt_renew_trend(uuid) from public, anon, authenticated;

create or replace function public.mgmt_x_renewals(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with v as (select * from private.mgmt_renew_value(p_tenant)),
  t as (select * from private.mgmt_renew_trend(p_tenant) where m >= (date_trunc('month', current_date) - interval '12 months')::date)
  select jsonb_build_object(
    'risk', (select jsonb_object_agg(p.k, jsonb_build_object(
        'r30', (select coalesce(sum(v.value), 0) from v where v.prog = p.k and v.ends <= current_date + 30),
        'r90', (select coalesce(sum(v.value), 0) from v where v.prog = p.k and v.ends <= current_date + 90))) from unnest(array['ss6', 'ss1', 'maa', 'ic']) p(k)),
    'trend', coalesce((select jsonb_agg(jsonb_build_object('m', to_char(z.m, 'YYYY-MM'), 'prog', z.prog, 'n', z.n, 'ok', z.ok) order by z.m, z.prog) from (
        select t.m, t.prog, count(*) n, count(*) filter (where t.ok) ok from t group by 1, 2) z), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_renewals(uuid) from public, anon;
grant execute on function public.mgmt_x_renewals(uuid) to authenticated;

-- ===== New vs Repeat: the first course people buy ("the door"), sleeping customers, top customers, revenue new vs repeat by month
create or replace function private.mgmt_customers(p_tenant uuid)
returns table (lead_id uuid, first_d date, last_d date, spend numeric, n int, door text)
language sql stable security definer set search_path = '' as $$
  select r.lead_id, min(r.d), max(r.d), sum(r.amount), count(*)::int, (array_agg(r.name order by r.d, r.amount desc, r.id))[1]
    from private.mgmt_real(p_tenant) r group by r.lead_id
$$;
revoke all on function private.mgmt_customers(uuid) from public, anon, authenticated;

-- the door: Sampann Sadhana batches, Magic of Gratitude seasons and Dark Meditation events count as one course each
create or replace function private.mgmt_door(p_name text)
returns text language sql immutable set search_path = '' as $$
  select case when p_name ~* '^\s*Batch\s+\d+.*21 Days of Manifestation Mastery' then '21 Days of Manifestation Mastery'
              when p_name ~* '^\s*Batch\s+\d+' then 'Sampann Sadhana'
              when p_name ~* 'Magic of Gratitude.*\(Season\s+\d+\)' then 'Magic of Gratitude'
              when p_name ilike 'Dark Meditation%' then 'Dark Meditation'
              when p_name ~* '^\s*Aadhy[a]+\s+Shakti' then 'Aadhyaa Shakti'
              else p_name end
$$;

create or replace function public.mgmt_x_growth(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with c as (select * from private.mgmt_customers(p_tenant)),
  r as (select * from private.mgmt_real(p_tenant)),
  fm as (select c.lead_id, date_trunc('month', c.first_d)::date fm from c)
  select jsonb_build_object(
    'customers', (select count(*) from c),
    'doors', coalesce((select jsonb_agg(jsonb_build_object('name', z.door, 'n', z.n) order by z.n desc) from (
        select private.mgmt_door(c.door) door, count(*) n from c group by 1 order by 2 desc limit 12) z), '[]'::jsonb),
    'dormant', (select count(*) from c where c.last_d < current_date - 180),
    'dormant_rs', (select coalesce(sum(c.spend), 0) from c where c.last_d < current_date - 180),
    'top20_rs', (select coalesce(sum(z.spend), 0) from (select c.spend from c order by c.spend desc limit 20) z),
    'all_rs', (select coalesce(sum(c.spend), 0) from c),
    'months', coalesce((select jsonb_agg(jsonb_build_object('m', to_char(z.m, 'YYYY-MM'), 'new_rs', z.new_rs, 'rep_rs', z.rep_rs) order by z.m) from (
        select date_trunc('month', r.d)::date m,
               coalesce(sum(r.amount) filter (where fm.fm = date_trunc('month', r.d)::date), 0) new_rs,
               coalesce(sum(r.amount) filter (where fm.fm < date_trunc('month', r.d)::date), 0) rep_rs
          from r join fm on fm.lead_id = r.lead_id group by 1) z), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_growth(uuid) from public, anon;
grant execute on function public.mgmt_x_growth(uuid) to authenticated;

-- ===== One product (Vision Board): failed payments, coupons, full price / discount / free; last year's buyers who have not bought yet
-- p_arg = 'product name' or 'product name|last year''s product name'
create or replace function private.mgmt_full_price(p_tenant uuid, p_name text)
returns numeric language sql stable security definer set search_path = '' as $$
  select max(coalesce((pr.tm_meta->'prices'->>'inr')::numeric, round(pr.price * 1.18))) from public.products pr where pr.tenant_id = p_tenant and pr.name = p_name
$$;

create or replace function public.mgmt_x_product(p_tenant uuid, p_arg text)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb; v_name text := split_part(p_arg, '|', 1); v_prev text := nullif(split_part(p_arg, '|', 2), ''); v_full numeric;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  v_full := private.mgmt_full_price(p_tenant, v_name);
  with b as (select r.lead_id, sum(r.amount) amount, bool_or(r.coupon is not null) coupon from private.mgmt_real(p_tenant) r where r.name = v_name group by 1),
  pv as (select distinct r.lead_id from private.mgmt_real(p_tenant) r where r.name = v_prev),
  f as (select distinct c.lead_id from public.course_checkouts c join public.products pr on pr.id = c.product_id
         where c.tenant_id = p_tenant and pr.name = v_name and c.lead_id is not null and c.lead_id not in (select b.lead_id from b))
  select jsonb_build_object(
    'full_price', v_full,
    'full', (select count(*) from b where b.amount >= v_full - 1), 'discount', (select count(*) from b where b.amount > 0 and b.amount < v_full - 1),
    'free', (select count(*) from b where b.amount = 0), 'coupons', (select count(*) from b where b.coupon),
    'failed', (select count(*) from f),
    'prev_not', (select count(*) from pv where pv.lead_id not in (select b.lead_id from b)))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_product(uuid, text) from public, anon;
grant execute on function public.mgmt_x_product(uuid, text) to authenticated;

-- ===== Course groups: failed payments, coupons, when tickets sell (days before the last sale), episode to episode (Aadhyaa Shakti)
create or replace function public.mgmt_x_group(p_tenant uuid, p_group text)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with r as (select * from private.mgmt_real(p_tenant) r where private.mgmt_group_match(p_group, r.name, r.course_group)),
  le as (select r.name, max(r.d) last_d from r group by 1),
  f as (select distinct c.lead_id from public.course_checkouts c join public.products pr on pr.id = c.product_id
         where c.tenant_id = p_tenant and c.lead_id is not null and private.mgmt_group_match(p_group, pr.name, pr.course_group)
           and not exists (select 1 from r where r.lead_id = c.lead_id and r.product_id = c.product_id)),
  ep as (select substring(r.name from '(?i)Episode\s+(\d+)')::int e, r.lead_id from r where p_group = 'as' group by 1, 2)
  select jsonb_build_object(
    'failed', (select count(*) from f),
    'coupons', (select count(*) from r where r.coupon is not null),
    't1', (select count(*) from r join le on le.name = r.name where le.last_d - r.d <= 7),
    't2', (select count(*) from r join le on le.name = r.name where le.last_d - r.d between 8 and 30),
    't3', (select count(*) from r join le on le.name = r.name where le.last_d - r.d > 30),
    'episodes', coalesce((select jsonb_agg(jsonb_build_object('e', z.e, 'n', z.n, 'next', z.nx, 'has_next', z.has_next) order by z.e) from (
        select a.e, count(*) n, count(*) filter (where exists (select 1 from ep b where b.e = a.e + 1 and b.lead_id = a.lead_id)) nx,
               exists (select 1 from ep b where b.e = a.e + 1) has_next
          from ep a where a.e is not null group by a.e) z), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_x_group(uuid, text) from public, anon;
grant execute on function public.mgmt_x_group(uuid, text) to authenticated;

-- ===== Leads -> Customers
create or replace function private.mgmt_lead_rows(p_tenant uuid)
returns table (lead_id uuid, created date, source_id uuid, source text, is_customer boolean, first_d date)
language sql stable security definer set search_path = '' as $$
  with c as (select r.lead_id, min(r.d) first_d from private.mgmt_real(p_tenant) r group by 1)
  select l.id, (l.created_at at time zone 'Asia/Kolkata')::date, l.source_id, coalesce(s.name, 'No source'), c.lead_id is not null, c.first_d
    from public.leads l left join public.lead_sources s on s.id = l.source_id left join c on c.lead_id = l.id
   where l.tenant_id = p_tenant and not coalesce(l.is_archived, false)
$$;
revoke all on function private.mgmt_lead_rows(uuid) from public, anon, authenticated;

create or replace function public.mgmt_leads(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with l as (select * from private.mgmt_lead_rows(p_tenant))
  select jsonb_build_object(
    'today', current_date,
    'leads', (select count(*) from l), 'customers', (select count(*) from l where is_customer), 'never', (select count(*) from l where not is_customer),
    'sources', coalesce((select jsonb_agg(jsonb_build_object('id', z.source_id, 'name', z.source, 'leads', z.n, 'customers', z.c) order by z.n desc) from (
        select l.source_id, l.source, count(*) n, count(*) filter (where l.is_customer) c from l group by 1, 2) z), '[]'::jsonb),
    'months', coalesce((select jsonb_agg(jsonb_build_object('m', to_char(z.m, 'YYYY-MM'), 'leads', z.n, 'customers', z.c) order by z.m) from (
        select date_trunc('month', l.created)::date m, count(*) n, count(*) filter (where l.is_customer) c from l
         where l.created >= (date_trunc('month', current_date) - interval '12 months')::date group by 1) z), '[]'::jsonb))
    into res;
  return res;
end $$;
revoke all on function public.mgmt_leads(uuid) from public, anon;
grant execute on function public.mgmt_leads(uuid) to authenticated;
