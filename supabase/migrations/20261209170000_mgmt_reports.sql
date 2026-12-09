-- Management reports (Amiett, CEO view): Sampann Sadhana batches, Manifest Anything Academy (MAA), Inner Circle,
-- expired & renewals, upgrade to Academy, new vs repeat growth. Adds functions only; reads purchases / subscriptions.
-- Programs are found by the course's group in Masters (products.course_group): 'Sampann Sadhana', 'Academy', 'Inner Circle'.
-- Real course purchases only (access_kind null or 'course'), status 'active'. Days are IST purchase dates.

-- Sampann Sadhana: who is in each batch. A single-batch purchase ("Batch 29: Sampann Sadhana") puts a person in that batch;
-- a 6-month / 1-year edition (subscriptions, plan series 'Sampann Sadhana') puts them in every batch it covers.
create or replace function private.mgmt_ss(p_tenant uuid)
returns table (batch int, lead_id uuid, via text, reg_date date, amount numeric)
language sql stable security definer set search_path = '' as $$
  with single as (
    select substring(pr.name from '^\s*Batch\s+(\d+)')::int batch, pu.lead_id, 'batch'::text via, pu.purchase_date reg_date, pu.total_amount amount
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and pr.course_group = 'Sampann Sadhana' and pr.name ~* '^\s*Batch\s+\d+'),
  top as (select max(batch) b from single),
  ed as (
    select g.b batch, s.lead_id, case when sp.months >= 12 then '1y' else '6m' end via, s.start_date reg_date, 0::numeric amount
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
      cross join lateral generate_series(s.start_batch, s.start_batch + greatest(sp.months, 1) - 1) g(b)
     where s.tenant_id = p_tenant and sp.series_group = 'Sampann Sadhana' and s.cancelled_at is null and s.start_batch is not null
       and g.b <= (select b from top))
  select * from single where batch is not null
  union all
  select * from ed
$$;

-- each person's first-ever real course purchase, and whether they ever bought outside Sampann Sadhana / ever bought Academy
create or replace function private.mgmt_people(p_tenant uuid)
returns table (lead_id uuid, first_date date, academy_first date, other_course boolean)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date),
         min(pu.purchase_date) filter (where pr.course_group = 'Academy'),
         bool_or(coalesce(pr.course_group, '') <> 'Sampann Sadhana')
    from public.purchases pu left join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
   group by pu.lead_id
$$;

-- Academy (MAA): one row per member. Each Academy purchase (12-month, self-paced, renewal) gives 12 months;
-- valid till = the later of (first purchase + 12 months × purchases) and (last purchase + 12 months).
create or replace function private.mgmt_academy(p_tenant uuid)
returns table (lead_id uuid, joined date, last_date date, purchases int, valid_till date, revenue numeric)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date), max(pu.purchase_date), count(*)::int,
         greatest(min(pu.purchase_date) + make_interval(months => 12 * count(*)::int), max(pu.purchase_date) + interval '12 months')::date,
         coalesce(sum(pu.total_amount), 0)
    from public.purchases pu join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
     and pr.course_group = 'Academy' and pu.lead_id is not null
   group by pu.lead_id
$$;

-- Inner Circle: subscriptions on the 'Inner Circle' plan, plus people who bought the Inner Circle course without one (12 months from purchase)
create or replace function private.mgmt_inner(p_tenant uuid)
returns table (lead_id uuid, joined date, valid_till date, amount numeric, due_on date, due_amount numeric, terms int)
language sql stable security definer set search_path = '' as $$
  with s as (
    select s.lead_id, min(s.start_date) joined, max(s.end_date) valid_till, sum(coalesce(s.amount, 0)) amount,
           min(s.next_due_on) filter (where coalesce(s.next_due_amount, 0) > 0) due_on, sum(coalesce(s.next_due_amount, 0)) due_amount, count(*)::int terms
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.name ilike 'Inner Circle%' and s.cancelled_at is null
     group by s.lead_id),
  b as (
    select pu.lead_id, min(pu.purchase_date) joined, (max(pu.purchase_date) + interval '12 months')::date valid_till, sum(pu.total_amount) amount, count(*)::int terms
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and pr.course_group = 'Inner Circle' and pu.lead_id is not null
     group by pu.lead_id)
  select s.lead_id, s.joined, s.valid_till, s.amount, s.due_on, s.due_amount, s.terms from s
  union all
  select b.lead_id, b.joined, b.valid_till, b.amount, null, 0, b.terms from b where b.lead_id not in (select lead_id from s where lead_id is not null)
$$;

-- Sampann Sadhana editions (6-month / 1-year subscriptions) with their end, and whether the person came back after it
create or replace function private.mgmt_ss_subs(p_tenant uuid)
returns table (lead_id uuid, plan text, start_date date, end_date date, renewed_on date)
language sql stable security definer set search_path = '' as $$
  with s as (
    select s.id, s.lead_id, sp.name plan, s.start_date, s.end_date
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
     where s.tenant_id = p_tenant and sp.series_group = 'Sampann Sadhana' and s.cancelled_at is null)
  , x as (select * from private.mgmt_ss(p_tenant))
  select s.lead_id, s.plan, s.start_date, s.end_date,
         (select min(x.reg_date) from x
           where x.lead_id = s.lead_id and x.reg_date >= s.end_date - 30 and (x.via = 'batch' or x.reg_date > s.start_date))
    from s
$$;

revoke all on function private.mgmt_ss(uuid), private.mgmt_people(uuid), private.mgmt_academy(uuid), private.mgmt_inner(uuid), private.mgmt_ss_subs(uuid) from public, anon, authenticated;

-- Sampann Sadhana: every batch with its people and its registration timing.
-- A batch's sale window opens on its first sales day (ignoring a stray early sale) and closes the day before the next batch opens.
create or replace function public.mgmt_sampann(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  x as (select * from private.mgmt_ss(p_tenant)),
  pe as (select * from private.mgmt_people(p_tenant)),
  w as (
    select batch, percentile_disc(0.005) within group (order by reg_date) open_d, max(reg_date) last_d
      from x where via = 'batch' group by batch),
  w2 as (select batch, open_d, last_d, (lead(open_d) over (order by batch) - 1) close_d from w),
  part as (
    select x.batch, x.lead_id, min(x.via) filter (where x.via = 'batch') single, bool_or(x.via = '6m') e6, bool_or(x.via = '1y') e1
      from x group by x.batch, x.lead_id),
  ps as (
    select p.batch,
           count(*) participants,
           count(*) filter (where p.single is not null) single_n,
           count(*) filter (where p.single is null and p.e6) e6_n,
           count(*) filter (where p.single is null and p.e1) e1_n,
           count(*) filter (where pe.first_date >= w2.open_d) new_n,
           count(*) filter (where q.lead_id is not null) from_prev,
           count(*) filter (where pe.academy_first is not null) academy_n,
           count(*) filter (where not coalesce(pe.other_course, false)) only_ss
      from part p left join pe on pe.lead_id = p.lead_id left join w2 on w2.batch = p.batch
      left join part q on q.batch = p.batch - 1 and q.lead_id = p.lead_id
     group by p.batch),
  dr as (
    select p.batch + 1 batch, count(*) dropped from part p
      left join part q on q.batch = p.batch + 1 and q.lead_id = p.lead_id
     where q.lead_id is null and p.batch < (select max(batch) from part)
     group by p.batch),
  t as (
    select x.batch, sum(x.amount) revenue,
           count(*) filter (where x.reg_date - w2.open_d between 0 and 9) d1,
           count(*) filter (where x.reg_date - w2.open_d between 10 and 19) d2,
           count(*) filter (where x.reg_date - w2.open_d >= 20 and (w2.close_d is null or x.reg_date <= w2.close_d)) d3,
           count(*) filter (where x.reg_date < w2.open_d) early,
           count(*) filter (where x.reg_date - w2.open_d between 0 and 2) first3,
           count(*) filter (where w2.close_d is not null and x.reg_date between w2.close_d - 2 and w2.close_d) last3,
           count(*) filter (where w2.close_d is not null and x.reg_date > w2.close_d) after_close,
           array(select count(*) filter (where least(greatest(x2.reg_date - w2.open_d, 0) / 7, 4) = g) from generate_series(0, 4) g, x x2
                  where x2.batch = x.batch and x2.via = 'batch' group by g order by g) weeks,
           array(select count(*) filter (where x2.reg_date - w2.open_d <= g) from generate_series(0, 34) g, x x2
                  where x2.batch = x.batch and x2.via = 'batch' group by g order by g) cum
      from x join w2 on w2.batch = x.batch where x.via = 'batch' group by x.batch, w2.open_d, w2.close_d)
  select jsonb_build_object(
    'today', current_date,
    'batches', coalesce(jsonb_agg(jsonb_build_object(
      'batch', w2.batch, 'open', w2.open_d, 'close', w2.close_d, 'last_sale', w2.last_d,
      'participants', ps.participants, 'single', ps.single_n, 'e6', ps.e6_n, 'e1', ps.e1_n,
      'new', ps.new_n, 'returning', ps.participants - ps.new_n, 'from_prev', ps.from_prev, 'dropped', coalesce(dr.dropped, 0),
      'academy', ps.academy_n, 'only_ss', ps.only_ss, 'revenue', coalesce(t.revenue, 0),
      'd1', t.d1, 'd2', t.d2, 'd3', t.d3, 'early', t.early, 'first3', t.first3, 'last3', t.last3, 'after_close', t.after_close,
      'weeks', to_jsonb(t.weeks), 'cum', to_jsonb(t.cum)) order by w2.batch), '[]'::jsonb))
    into res
    from w2 join ps on ps.batch = w2.batch left join dr on dr.batch = w2.batch left join t on t.batch = w2.batch;
  return res;
end $$;

-- Academy (MAA) or Inner Circle: members, active / expired / expiring, renewals, part payments due, and month by month
create or replace function public.mgmt_membership(p_tenant uuid, p_program text)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb; m0 date := (date_trunc('month', current_date) - interval '17 months')::date; m1 date := (date_trunc('month', current_date) + interval '6 months')::date;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  if p_program not in ('academy', 'inner') then raise exception 'Unknown program'; end if;
  with
  mem as (
    select lead_id, joined, valid_till, purchases terms, revenue amount, null::date due_on, 0::numeric due_amount from private.mgmt_academy(p_tenant) where p_program = 'academy'
    union all
    select lead_id, joined, valid_till, terms, amount, due_on, due_amount from private.mgmt_inner(p_tenant) where p_program = 'inner'),
  buys as (
    select date_trunc('month', pu.purchase_date)::date m, count(*) n, sum(pu.total_amount) amt
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
       and pr.course_group = case p_program when 'academy' then 'Academy' else 'Inner Circle' end
     group by 1),
  months as (select generate_series(m0, m1, interval '1 month')::date m)
  select jsonb_build_object(
    'today', current_date,
    'total', (select count(*) from mem),
    'active', (select count(*) from mem where valid_till >= current_date),
    'expired', (select count(*) from mem where valid_till < current_date),
    'expiring30', (select count(*) from mem where valid_till between current_date and current_date + 30),
    'expiring60', (select count(*) from mem where valid_till between current_date and current_date + 60),
    'renewed', (select count(*) from mem where terms > 1),
    'revenue', (select coalesce(sum(amount), 0) from mem),
    'due_count', (select count(*) from mem where due_amount > 0),
    'due_amount', (select coalesce(sum(due_amount), 0) from mem),
    'overdue_count', (select count(*) from mem where due_amount > 0 and due_on < current_date),
    'months', (select jsonb_agg(jsonb_build_object(
        'm', to_char(mo.m, 'YYYY-MM'),
        'joined', (select count(*) from mem where date_trunc('month', joined) = mo.m),
        'purchases', coalesce(b.n, 0), 'revenue', coalesce(b.amt, 0),
        'ending', (select count(*) from mem where date_trunc('month', valid_till) = mo.m),
        'active', (select count(*) from mem where joined <= (mo.m + interval '1 month - 1 day')::date and valid_till >= (mo.m + interval '1 month - 1 day')::date)
      ) order by mo.m) from months mo left join buys b on b.m = mo.m))
    into res;
  return res;
end $$;

-- Expired & renewals: Sampann Sadhana editions, Academy and Inner Circle — who ended, who came back, who didn't, who ends soon
create or replace function public.mgmt_expiry(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb; m0 date := (date_trunc('month', current_date) - interval '11 months')::date; m1 date := (date_trunc('month', current_date) + interval '3 months')::date;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with
  ssub as (select * from private.mgmt_ss_subs(p_tenant)),
  live as (select distinct lead_id from ssub where end_date >= current_date),
  e as (
    select 'ss'::text prog, s.lead_id, s.end_date ends, s.renewed_on is not null came_back, l.lead_id is not null still_on
      from ssub s left join live l on l.lead_id = s.lead_id
    union all
    select 'academy', a.lead_id, a.valid_till, false, false from private.mgmt_academy(p_tenant) a
    union all
    select 'inner', i.lead_id, i.valid_till, false, false from private.mgmt_inner(p_tenant) i),
  months as (select generate_series(m0, m1, interval '1 month')::date m)
  select jsonb_build_object(
    'today', current_date,
    'programs', (select jsonb_agg(jsonb_build_object(
        'prog', p.prog,
        'ended', (select count(*) from e where e.prog = p.prog and e.ends < current_date),
        'came_back', (select count(*) from e where e.prog = p.prog and e.ends < current_date and (e.came_back or e.still_on)),
        'not_back', (select count(*) from e where e.prog = p.prog and e.ends < current_date and not (e.came_back or e.still_on)),
        'ending30', (select count(*) from e where e.prog = p.prog and e.ends between current_date and current_date + 30),
        'active', (select count(*) from e where e.prog = p.prog and e.ends >= current_date)) order by p.ord)
      from (values ('ss', 1), ('academy', 2), ('inner', 3)) p(prog, ord)),
    'months', (select jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
        'ss', (select count(*) from e where e.prog = 'ss' and date_trunc('month', e.ends) = mo.m),
        'academy', (select count(*) from e where e.prog = 'academy' and date_trunc('month', e.ends) = mo.m),
        'inner', (select count(*) from e where e.prog = 'inner' and date_trunc('month', e.ends) = mo.m)) order by mo.m) from months mo))
    into res;
  return res;
end $$;

-- Upgrade to Academy: people who bought another paid course in the dates picked while not an active Academy member;
-- per course (or course group): how many upgraded to Academy afterwards, and how many were called (follow-up done or AI call) after buying.
create or replace function private.mgmt_upgrade(p_tenant uuid, p_from date, p_to date)
returns table (key text, lead_id uuid, bought_on date, amount numeric, upgraded_on date, called boolean)
language sql stable security definer set search_path = '' as $$
  with ac as (select * from private.mgmt_academy(p_tenant)),
  b as (
    select coalesce(pr.course_group, pr.name, pu.name) key, pu.lead_id, min(pu.purchase_date) bought_on, sum(pu.total_amount) amount
      from public.purchases pu left join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
       and pu.total_amount > 0 and coalesce(pr.course_group, '') not in ('Academy', 'Inner Circle')
       and pu.purchase_date between coalesce(p_from, date '2000-01-01') and coalesce(p_to, current_date)
     group by 1, 2),
  firstac as (
    select pu.lead_id, array_agg(pu.purchase_date order by pu.purchase_date) ds
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pr.course_group = 'Academy'
     group by pu.lead_id)
  select b.key, b.lead_id, b.bought_on, b.amount,
         (select min(d) from unnest(f.ds) d where d > b.bought_on),
         exists (select 1 from public.follow_ups fu where fu.tenant_id = p_tenant and fu.lead_id = b.lead_id and fu.completed_at::date >= b.bought_on)
           or exists (select 1 from public.ai_calls c where c.tenant_id = p_tenant and c.lead_id = b.lead_id and c.placed_at::date >= b.bought_on)
    from b left join firstac f on f.lead_id = b.lead_id left join ac on ac.lead_id = b.lead_id
   where not (ac.lead_id is not null and ac.joined <= b.bought_on and ac.valid_till >= b.bought_on)
$$;

create or replace function public.mgmt_upgrade(p_tenant uuid, p_from date default null, p_to date default null)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with u as (select * from private.mgmt_upgrade(p_tenant, p_from, p_to))
  select jsonb_build_object(
    'buyers', (select count(distinct lead_id) from u),
    'upgraded', (select count(distinct lead_id) from u where upgraded_on is not null),
    'called', (select count(distinct lead_id) from u where called),
    'open_not_called', (select count(distinct lead_id) from u where upgraded_on is null and not called),
    'courses', coalesce((select jsonb_agg(r order by (r->>'buyers')::int desc) from (
        select jsonb_build_object('key', key, 'buyers', count(*), 'upgraded', count(*) filter (where upgraded_on is not null),
               'called', count(*) filter (where called), 'open', count(*) filter (where upgraded_on is null),
               'open_not_called', count(*) filter (where upgraded_on is null and not called), 'revenue', sum(amount)) r
          from u group by key) z), '[]'::jsonb))
    into res;
  return res;
end $$;

-- Growth: month by month — course purchases, people, how many were new (their first-ever purchase) and how many repeat
create or replace function public.mgmt_growth(p_tenant uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare res jsonb; m0 date := (date_trunc('month', current_date) - interval '17 months')::date;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  with pe as (select * from private.mgmt_people(p_tenant)),
  b as (
    select date_trunc('month', pu.purchase_date)::date m, pu.lead_id, pu.total_amount
      from public.purchases pu
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
       and pu.purchase_date >= m0),
  m as (
    select b.m, count(*) purchases, count(distinct b.lead_id) people, sum(b.total_amount) revenue,
           count(distinct b.lead_id) filter (where date_trunc('month', pe.first_date) = b.m) new_people,
           count(distinct b.lead_id) filter (where b.total_amount > 0) paid_people
      from b join pe on pe.lead_id = b.lead_id group by b.m)
  select jsonb_build_object('today', current_date, 'months', coalesce(jsonb_agg(jsonb_build_object(
      'm', to_char(m.m, 'YYYY-MM'), 'purchases', m.purchases, 'people', m.people, 'new', m.new_people,
      'repeat', m.people - m.new_people, 'paid_people', m.paid_people, 'revenue', m.revenue) order by m.m), '[]'::jsonb))
    into res from m;
  return res;
end $$;

-- The people behind any number on these reports (click a number → this list)
create or replace function public.mgmt_report_people(p_tenant uuid, p_kind text, p_a text default null, p_b text default null, p_from date default null, p_to date default null)
returns table (lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql stable security definer set search_path = '' set statement_timeout to '30s' as $$
declare
  v_batch int := case when p_kind = 'ss' then p_a::int end;
  v_month date := case when p_kind = 'growth' then to_date(p_a, 'YYYY-MM') end;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  with r as (
    -- Sampann Sadhana batch: p_a = batch, p_b = all | single | e6 | e1 | new | returning | from_prev | dropped | academy | only_ss
    select q.lead_id, q.d, q.amount, q.info from (
      with x as (select * from private.mgmt_ss(p_tenant) where p_kind = 'ss' and batch in (v_batch, v_batch - 1)),
      pe as (select * from private.mgmt_people(p_tenant) where p_kind = 'ss'),
      op as (select percentile_disc(0.005) within group (order by reg_date) o from x where batch = v_batch and via = 'batch'),
      cur as (select x.lead_id, min(x.reg_date) d, sum(x.amount) amount, string_agg(distinct case x.via when 'batch' then 'Batch' when '6m' then '6-month edition' else '1-year edition' end, ', ') info,
                     bool_or(x.via = 'batch') single, bool_or(x.via = '6m') e6, bool_or(x.via = '1y') e1 from x where batch = v_batch group by x.lead_id),
      prv as (select distinct x.lead_id, max(x.reg_date) d from x where batch = v_batch - 1 group by x.lead_id)
      select c.lead_id, c.d, c.amount, c.info from cur c left join pe on pe.lead_id = c.lead_id
       where p_b = 'all' or (p_b = 'single' and c.single) or (p_b = 'e6' and c.e6 and not c.single) or (p_b = 'e1' and c.e1 and not c.single)
          or (p_b = 'new' and pe.first_date >= (select o from op)) or (p_b = 'returning' and not (pe.first_date >= (select o from op)))
          or (p_b = 'from_prev' and c.lead_id in (select prv.lead_id from prv))
          or (p_b = 'academy' and pe.academy_first is not null) or (p_b = 'only_ss' and not coalesce(pe.other_course, false))
      union all
      select v.lead_id, v.d, 0, 'In Batch ' || (v_batch - 1) || ', not in Batch ' || v_batch from prv v where p_b = 'dropped' and v.lead_id not in (select cur.lead_id from cur)
    ) q where p_kind = 'ss'
    union all
    -- Academy / Inner Circle: p_a = all | active | expired | expiring30 | expiring60 | renewed | due | overdue | joined | ending (p_b = YYYY-MM)
    select mm.lead_id, mm.valid_till, mm.amount,
           'Joined ' || to_char(mm.joined, 'DD Mon YYYY') || ' · valid till ' || to_char(mm.valid_till, 'DD Mon YYYY')
             || case when mm.terms > 1 then ' · ' || mm.terms || ' terms' else '' end
             || case when mm.due_amount > 0 then ' · due ₹' || to_char(mm.due_amount, 'FM99,99,999') || coalesce(' on ' || to_char(mm.due_on, 'DD Mon'), '') else '' end
      from (
        select a.lead_id, a.joined, a.valid_till, a.purchases terms, a.revenue amount, null::date due_on, 0::numeric due_amount from private.mgmt_academy(p_tenant) a where p_kind = 'academy'
        union all
        select i.lead_id, i.joined, i.valid_till, i.terms, i.amount, i.due_on, i.due_amount from private.mgmt_inner(p_tenant) i where p_kind = 'inner') mm
     where p_kind in ('academy', 'inner') and (
           p_a = 'all' or (p_a = 'active' and mm.valid_till >= current_date) or (p_a = 'expired' and mm.valid_till < current_date)
        or (p_a = 'expiring30' and mm.valid_till between current_date and current_date + 30)
        or (p_a = 'expiring60' and mm.valid_till between current_date and current_date + 60)
        or (p_a = 'renewed' and mm.terms > 1) or (p_a = 'due' and mm.due_amount > 0) or (p_a = 'overdue' and mm.due_amount > 0 and mm.due_on < current_date)
        or (p_a = 'joined' and to_char(mm.joined, 'YYYY-MM') = p_b) or (p_a = 'ending' and to_char(mm.valid_till, 'YYYY-MM') = p_b))
    union all
    -- Expired & renewals for Sampann Sadhana editions: p_a = ss, p_b = ended | came_back | not_back | ending30 | active | month YYYY-MM
    select s.lead_id, s.end_date, null::numeric, s.plan || ' · ended ' || to_char(s.end_date, 'DD Mon YYYY')
             || coalesce(' · back on ' || to_char(s.renewed_on, 'DD Mon YYYY'), '')
      from private.mgmt_ss_subs(p_tenant) s
     where p_kind = 'expiry' and p_a = 'ss' and (
           (p_b = 'ended' and s.end_date < current_date)
        or (p_b = 'came_back' and s.end_date < current_date and (s.renewed_on is not null or s.lead_id in (select z.lead_id from private.mgmt_ss_subs(p_tenant) z where z.end_date >= current_date)))
        or (p_b = 'not_back' and s.end_date < current_date and s.renewed_on is null and s.lead_id not in (select z.lead_id from private.mgmt_ss_subs(p_tenant) z where z.end_date >= current_date))
        or (p_b = 'ending30' and s.end_date between current_date and current_date + 30)
        or (p_b = 'active' and s.end_date >= current_date)
        or (p_b ~ '^\d{4}-\d{2}$' and to_char(s.end_date, 'YYYY-MM') = p_b))
    union all
    -- Upgrade to Academy: p_a = course key (null = all), p_b = all | upgraded | open | called | open_not_called
    select u.lead_id, u.bought_on, u.amount, u.key || coalesce(' · Academy on ' || to_char(u.upgraded_on, 'DD Mon YYYY'), '') || case when u.called then ' · called' else ' · not called' end
      from private.mgmt_upgrade(p_tenant, p_from, p_to) u
     where p_kind = 'upgrade' and (p_a is null or u.key = p_a) and (
           p_b = 'all' or (p_b = 'upgraded' and u.upgraded_on is not null) or (p_b = 'open' and u.upgraded_on is null)
        or (p_b = 'called' and u.called) or (p_b = 'open_not_called' and u.upgraded_on is null and not u.called))
    union all
    -- Growth: p_a = YYYY-MM, p_b = all | new | repeat
    select g.lead_id, g.d, g.amount, case when g.is_new then 'First purchase this month' else 'Bought before' end from (
      select pu.lead_id, min(pu.purchase_date) d, sum(pu.total_amount) amount, date_trunc('month', min(pe.first_date))::date = v_month is_new
        from public.purchases pu join private.mgmt_people(p_tenant) pe on pe.lead_id = pu.lead_id
       where p_kind = 'growth' and pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
         and pu.purchase_date >= v_month and pu.purchase_date < (v_month + interval '1 month')::date
       group by pu.lead_id) g
     where p_kind = 'growth' and (p_b = 'all' or (p_b = 'new' and g.is_new) or (p_b = 'repeat' and not g.is_new))
  )
  select r.lead_id, trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')), l.phone, l.email, r.d, r.amount, r.info
    from r join public.leads l on l.id = r.lead_id and l.tenant_id = p_tenant
   order by r.d desc nulls last
   limit 5000;
end $$;

revoke all on function private.mgmt_upgrade(uuid, date, date) from public, anon, authenticated;
revoke all on function public.mgmt_sampann(uuid), public.mgmt_membership(uuid, text), public.mgmt_expiry(uuid), public.mgmt_upgrade(uuid, date, date),
  public.mgmt_growth(uuid), public.mgmt_report_people(uuid, text, text, text, date, date) from public, anon;
grant execute on function public.mgmt_sampann(uuid), public.mgmt_membership(uuid, text), public.mgmt_expiry(uuid), public.mgmt_upgrade(uuid, date, date),
  public.mgmt_growth(uuid), public.mgmt_report_people(uuid, text, text, text, date, date) to authenticated;

-- the Reports pages in Amiett's menu (other workspaces don't see them)
update public.tenants t set extra_pages = coalesce(t.extra_pages, '{}') || array(
    select p from unnest(array['/mgmt/sampann-sadhana', '/mgmt/academy', '/mgmt/inner-circle', '/mgmt/expired', '/mgmt/upgrade', '/mgmt/growth']) p
     where not (p = any(coalesce(t.extra_pages, '{}'))))
 where t.id = 'a9bcb05d-64c1-4037-8812-e659303ae35e';
