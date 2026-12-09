-- Batch reports for more than one program: 'ss' = Sampann Sadhana (course group), 'dmm' = 21 Days of Manifestation Mastery
-- (courses named "Batch N: 21 Days of Manifestation Mastery…"). Same report for both; Sampann Sadhana's functions now call these.
-- Also: a batch is "open" only while it is the newest one and sold in the last 30 days; people list "no_academy".

create or replace function private.mgmt_prog_match(p_prog text, p_name text, p_group text)
returns boolean language sql immutable set search_path = '' as $$
  select case p_prog
           when 'ss' then coalesce(p_group, '') = 'Sampann Sadhana'
           when 'dmm' then coalesce(p_name, '') ~* '21 Days of Manifestation Mastery'
           else false end
$$;

create or replace function private.mgmt_batch_rows(p_tenant uuid, p_prog text)
returns table (batch int, lead_id uuid, via text, reg_date date, amount numeric)
language sql stable security definer set search_path = '' as $$
  with single as (
    select substring(pr.name from '^\s*Batch\s+(\d+)')::int batch, pu.lead_id, 'batch'::text via, pu.purchase_date reg_date, pu.total_amount amount
      from public.purchases pu join public.products pr on pr.id = pu.product_id
     where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course'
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

create or replace function private.mgmt_batch_reg(p_tenant uuid, p_prog text)
returns table (batch int, lead_id uuid, via text, reg_date date)
language sql stable security definer set search_path = '' as $$
  select x.batch, x.lead_id, x.via, x.reg_date from private.mgmt_batch_rows(p_tenant, p_prog) x where x.via = 'batch'
  union all
  select s.start_batch, s.lead_id, case when sp.months >= 12 then '1y' else '6m' end, s.start_date
    from public.subscriptions s join public.subscription_plans sp on sp.id = s.plan_id
   where s.tenant_id = p_tenant and private.mgmt_prog_match(p_prog, sp.series_group, sp.series_group)
     and s.cancelled_at is null and s.start_batch is not null
$$;

create or replace function private.mgmt_batch_windows(p_tenant uuid, p_prog text)
returns table (batch int, open_d date, last_d date, close_d date)
language sql stable security definer set search_path = '' as $$
  with r as (
    select x.batch,
           coalesce(min(x.reg_date) filter (where x.amount > 0), min(x.reg_date)) first_d,
           coalesce(max(x.reg_date) filter (where x.amount > 0), max(x.reg_date)) last_d
      from private.mgmt_batch_rows(p_tenant, p_prog) x where x.via = 'batch' group by x.batch),
  pc as (
    select substring(pr.name from '^\s*Batch\s+(\d+)')::int batch,
           min(((pr.tm_meta->>'created_at')::timestamptz at time zone 'Asia/Kolkata')::date) made
      from public.products pr
     where pr.tenant_id = p_tenant and pr.name ~* '^\s*Batch\s+\d+' and private.mgmt_prog_match(p_prog, pr.name, pr.course_group)
       and pr.tm_meta ? 'created_at'
     group by 1)
  select r.batch, least(coalesce(pc.made, r.first_d), r.first_d), r.last_d,
         case when r.batch < (select max(batch) from r) or r.last_d < current_date - 30 then r.last_d end
    from r left join pc on pc.batch = r.batch
$$;

-- each person: first-ever real course purchase, first Academy purchase, and whether they ever bought outside this program
create or replace function private.mgmt_people_prog(p_tenant uuid, p_prog text)
returns table (lead_id uuid, first_date date, academy_first date, other_course boolean)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date),
         min(pu.purchase_date) filter (where pr.course_group = 'Academy'),
         bool_or(not private.mgmt_prog_match(p_prog, coalesce(pr.name, pu.name), pr.course_group))
    from public.purchases pu left join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
     and coalesce(pu.notes, '') not ilike 'Included free on TagMango%'
   group by pu.lead_id
$$;

-- Sampann Sadhana's helpers = the general ones for 'ss'
create or replace function private.mgmt_ss(p_tenant uuid)
returns table (batch int, lead_id uuid, via text, reg_date date, amount numeric)
language sql stable security definer set search_path = '' as $$ select * from private.mgmt_batch_rows(p_tenant, 'ss') $$;
create or replace function private.mgmt_ss_reg(p_tenant uuid)
returns table (batch int, lead_id uuid, via text, reg_date date)
language sql stable security definer set search_path = '' as $$ select * from private.mgmt_batch_reg(p_tenant, 'ss') $$;
create or replace function private.mgmt_ss_windows(p_tenant uuid)
returns table (batch int, open_d date, last_d date, close_d date)
language sql stable security definer set search_path = '' as $$ select * from private.mgmt_batch_windows(p_tenant, 'ss') $$;
create or replace function private.mgmt_people(p_tenant uuid)
returns table (lead_id uuid, first_date date, academy_first date, other_course boolean)
language sql stable security definer set search_path = '' as $$ select * from private.mgmt_people_prog(p_tenant, 'ss') $$;

revoke all on function private.mgmt_prog_match(text, text, text), private.mgmt_batch_rows(uuid, text), private.mgmt_batch_reg(uuid, text),
  private.mgmt_batch_windows(uuid, text), private.mgmt_people_prog(uuid, text) from public, anon, authenticated;

-- the batch report for any program: made from mgmt_sampann's body; mgmt_sampann becomes mgmt_batches(…, 'ss')
do $$
declare d text;
begin
  if to_regprocedure('public.mgmt_batches(uuid,text)') is null then
    d := pg_get_functiondef('public.mgmt_sampann(uuid)'::regprocedure);
    d := replace(d, 'public.mgmt_sampann(p_tenant uuid)', 'public.mgmt_batches(p_tenant uuid, p_prog text)');
    d := replace(d, 'private.mgmt_ss(p_tenant)', 'private.mgmt_batch_rows(p_tenant, p_prog)');
    d := replace(d, 'private.mgmt_people(p_tenant)', 'private.mgmt_people_prog(p_tenant, p_prog)');
    d := replace(d, 'private.mgmt_ss_windows(p_tenant)', 'private.mgmt_batch_windows(p_tenant, p_prog)');
    d := replace(d, 'private.mgmt_ss_reg(p_tenant)', 'private.mgmt_batch_reg(p_tenant, p_prog)');
    if position('mgmt_batch_rows' in d) = 0 or position('mgmt_batch_windows' in d) = 0 or position('mgmt_batch_reg' in d) = 0 then
      raise exception 'mgmt_batches: text not found';
    end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('v_prog' in d) = 0 then
    d := replace(d, E'v_batch int := case when p_kind = ''ss'' then p_a::int end;',
                    E'v_batch int := case when p_kind in (''ss'', ''dmm'') then p_a::int end;\n  v_prog text := case when p_kind in (''ss'', ''dmm'') then p_kind end;');
    d := replace(d, E'private.mgmt_ss(p_tenant) where p_kind = ''ss''', E'private.mgmt_batch_rows(p_tenant, v_prog) where p_kind in (''ss'', ''dmm'')');
    d := replace(d, E'private.mgmt_people(p_tenant) where p_kind = ''ss''', E'private.mgmt_people_prog(p_tenant, v_prog) where p_kind in (''ss'', ''dmm'')');
    d := replace(d, E'private.mgmt_ss_windows(p_tenant) w where p_kind = ''ss''', E'private.mgmt_batch_windows(p_tenant, v_prog) w where p_kind in (''ss'', ''dmm'')');
    d := replace(d, E') q where p_kind = ''ss''', E') q where p_kind in (''ss'', ''dmm'')');
    d := replace(d, E'or (p_b = ''academy'' and pe.academy_first is not null)', E'or (p_b = ''academy'' and pe.academy_first is not null) or (p_b = ''no_academy'' and pe.academy_first is null)');
    if position('mgmt_batch_rows(p_tenant, v_prog)' in d) = 0 or position('mgmt_people_prog(p_tenant, v_prog)' in d) = 0
       or position('mgmt_batch_windows(p_tenant, v_prog)' in d) = 0 or position('no_academy' in d) = 0 or position(E') q where p_kind in' in d) = 0 then
      raise exception 'mgmt_report_people: text not found';
    end if;
    execute d;
  end if;
end $$;

create or replace function public.mgmt_sampann(p_tenant uuid)
returns jsonb language sql stable security definer set search_path = '' as $$ select public.mgmt_batches(p_tenant, 'ss') $$;

revoke all on function public.mgmt_batches(uuid, text) from public, anon;
grant execute on function public.mgmt_batches(uuid, text) to authenticated;

update public.tenants t set extra_pages = coalesce(t.extra_pages, '{}') || array['/mgmt/21-days']
 where t.id = 'a9bcb05d-64c1-4037-8812-e659303ae35e' and not ('/mgmt/21-days' = any(coalesce(t.extra_pages, '{}')));
