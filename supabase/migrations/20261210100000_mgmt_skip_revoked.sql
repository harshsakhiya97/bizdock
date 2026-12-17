-- Management reports: leave out purchases revoked on TagMango (purchases.tm_revoked_at, Release 0.61), like the course reports.
-- Their linked subscriptions are already cancelled ('Revoked on TagMango'), so editions / Inner Circle drop out by themselves.

create or replace function private.mgmt_batch_rows(p_tenant uuid, p_prog text)
returns table (batch int, lead_id uuid, via text, reg_date date, amount numeric)
language sql stable security definer set search_path = '' as $$
  with single as (
    select substring(pr.name from '^\s*Batch\s+(\d+)')::int batch, pu.lead_id, 'batch'::text via, pu.purchase_date reg_date, pu.total_amount amount
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and pr.name ~* '^\s*Batch\s+\d+' and private.mgmt_prog_match(p_prog, pr.name, pr.course_group)),
  top as (select max(batch) b from single),
  ed as (
    select g.b batch, s.lead_id, case when sp.months >= 12 then '1y' else '6m' end via, s.start_date reg_date, 0::numeric amount
      from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
      cross join lateral generate_series(s.start_batch, s.start_batch + greatest(sp.months, 1) - 1) g(b)
     where s.tenant_id = p_tenant and private.mgmt_prog_match(p_prog, sp.series_group, sp.series_group)
       and s.cancelled_at is null and s.start_batch is not null and g.b <= (select b from top))
  select * from single where batch is not null
  union all
  select * from ed
$$;

create or replace function private.mgmt_people_prog(p_tenant uuid, p_prog text)
returns table (lead_id uuid, first_date date, academy_first date, other_course boolean)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date),
         min(pu.purchase_date) filter (where pr.course_group = 'Academy'),
         bool_or(not private.mgmt_prog_match(p_prog, coalesce(pr.name, pu.name), pr.course_group))
    from public.purchases pu left join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
     and coalesce(pu.notes, '') not ilike 'Included free on TagMango%' and pu.tm_revoked_at is null
   group by pu.lead_id
$$;

create or replace function private.mgmt_academy(p_tenant uuid)
returns table (lead_id uuid, joined date, last_date date, purchases int, valid_till date, revenue numeric)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date), max(pu.purchase_date), count(*)::int,
         greatest(min(pu.purchase_date) + make_interval(months => 12 * count(*)::int), max(pu.purchase_date) + interval '12 months')::date,
         coalesce(sum(pu.total_amount), 0)
    from public.purchases pu join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
     and pr.course_group = 'Academy' and pu.lead_id is not null
   group by pu.lead_id
$$;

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
     where pu.tenant_id = p_tenant and pu.status = 'active' and pu.tm_revoked_at is null and pr.course_group = 'Inner Circle' and pu.lead_id is not null
     group by pu.lead_id)
  select s.lead_id, s.joined, s.valid_till, s.amount, s.due_on, s.due_amount, s.terms from s
  union all
  select b.lead_id, b.joined, b.valid_till, b.amount, null, 0, b.terms from b where b.lead_id not in (select lead_id from s where lead_id is not null)
$$;

create or replace function private.mgmt_upgrade(p_tenant uuid, p_from date, p_to date)
returns table (key text, lead_id uuid, bought_on date, amount numeric, upgraded_on date, called boolean)
language sql stable security definer set search_path = '' as $$
  with ac as (select * from private.mgmt_academy(p_tenant)),
  b as (
    select coalesce(pr.course_group, pr.name, pu.name) key, pu.lead_id, min(pu.purchase_date) bought_on, sum(pu.total_amount) amount
      from public.purchases pu left join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
       and pu.tm_revoked_at is null
       and pu.total_amount > 0 and coalesce(pr.course_group, '') not in ('Academy', 'Inner Circle')
       and pu.purchase_date between coalesce(p_from, date '2000-01-01') and coalesce(p_to, current_date)
     group by 1, 2),
  firstac as (
    select pu.lead_id, array_agg(pu.purchase_date order by pu.purchase_date) ds
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.tm_revoked_at is null
       and pr.course_group = 'Academy'
     group by pu.lead_id)
  select b.key, b.lead_id, b.bought_on, b.amount,
         (select min(d) from unnest(f.ds) d where d > b.bought_on),
         exists (select 1 from public.follow_ups fu where fu.tenant_id = p_tenant and fu.lead_id = b.lead_id and fu.completed_at::date >= b.bought_on)
           or exists (select 1 from public.ai_calls c where c.tenant_id = p_tenant and c.lead_id = b.lead_id and c.placed_at::date >= b.bought_on)
    from b left join firstac f on f.lead_id = b.lead_id left join ac on ac.lead_id = b.lead_id
   where not (ac.lead_id is not null and ac.joined <= b.bought_on and ac.valid_till >= b.bought_on)
$$;

revoke all on function private.mgmt_batch_rows(uuid, text), private.mgmt_people_prog(uuid, text), private.mgmt_academy(uuid),
  private.mgmt_inner(uuid), private.mgmt_upgrade(uuid, date, date) from public, anon, authenticated;

do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_membership(uuid,text)'::regprocedure);
  if position('tm_revoked_at' in d) = 0 then
    d := replace(d, E'and pr.course_group = case p_program', E'and pu.tm_revoked_at is null\n       and pr.course_group = case p_program');
    if position('tm_revoked_at' in d) = 0 then raise exception 'mgmt_membership: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_growth(uuid)'::regprocedure);
  if position('tm_revoked_at' in d) = 0 then
    d := replace(d, E'not ilike ''Included free on TagMango%'')', E'not ilike ''Included free on TagMango%'' and pu.tm_revoked_at is null)');
    if position('tm_revoked_at' in d) = 0 then raise exception 'mgmt_growth: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('tm_revoked_at' in d) = 0 then
    d := replace(d, E'and coalesce(pu.notes, '''') not ilike ''Included free on TagMango%''', E'and coalesce(pu.notes, '''') not ilike ''Included free on TagMango%'' and pu.tm_revoked_at is null');
    if position('tm_revoked_at' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
