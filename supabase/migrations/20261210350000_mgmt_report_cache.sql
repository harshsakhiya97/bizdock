-- Reports open fast: each report's result is kept ready in private.report_cache and refreshed in the background.
--  * public.mgmt_report(tenant, fn, arg): the ready result (computed once, live, the first time it is asked for).
--  * Any change to purchases, subscriptions, subscription payments or products marks the tenant "to refresh"
--    (statement triggers, one cheap insert, only for tenants that use the reports).
--  * Every 5 minutes a job refreshes the marked tenants' reports, and every report once a day (dates like "today" move).
-- Only adds: two tables, functions, triggers, one cron job.
create table if not exists private.report_cache (
  tenant_id uuid not null,
  fn text not null,
  arg text not null default '',
  data jsonb,
  computed_at timestamptz not null default now(),
  ms int,
  primary key (tenant_id, fn, arg)
);
create table if not exists private.report_dirty (
  tenant_id uuid primary key,
  since timestamptz not null default now()
);
revoke all on private.report_cache, private.report_dirty from public, anon, authenticated;

-- the report functions that may be cached (nothing else can be run through mgmt_report)
create or replace function private.mgmt_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['mgmt_batches', 'mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth', 'mgmt_product', 'mgmt_group']
$$;

-- run one report (as the caller; the report checks membership itself)
create or replace function private.mgmt_report_run(p_tenant uuid, p_fn text, p_arg text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare res jsonb;
begin
  if not (p_fn = any (private.mgmt_report_fns())) then raise exception 'Unknown report %', p_fn; end if;
  if p_fn in ('mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth') then
    execute format('select public.%I($1)', p_fn) into res using p_tenant;
  else
    execute format('select public.%I($1, $2)', p_fn) into res using p_tenant, p_arg;
  end if;
  return res;
end $$;
revoke all on function private.mgmt_report_run(uuid, text, text) from public, anon, authenticated;

-- the report for the page: ready result, or computed now and kept
create or replace function public.mgmt_report(p_tenant uuid, p_fn text, p_arg text default '')
returns jsonb language plpgsql volatile security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb; t0 timestamptz := clock_timestamp(); v_at timestamptz;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  if not (p_fn = any (private.mgmt_report_fns())) then raise exception 'Unknown report %', p_fn; end if;
  select c.data, c.computed_at into res, v_at from private.report_cache c where c.tenant_id = p_tenant and c.fn = p_fn and c.arg = coalesce(p_arg, '');
  if res is null then
    res := private.mgmt_report_run(p_tenant, p_fn, coalesce(p_arg, ''));
    v_at := now();
    insert into private.report_cache (tenant_id, fn, arg, data, computed_at, ms)
    values (p_tenant, p_fn, coalesce(p_arg, ''), res, v_at, (extract(epoch from clock_timestamp() - t0) * 1000)::int)
    on conflict (tenant_id, fn, arg) do update set data = excluded.data, computed_at = excluded.computed_at, ms = excluded.ms;
  end if;
  return res || jsonb_build_object('_at', v_at);
end $$;
revoke all on function public.mgmt_report(uuid, text, text) from public, anon;
grant execute on function public.mgmt_report(uuid, text, text) to authenticated;

-- refresh every kept report of one tenant (runs as one of its active members, so the reports' own checks pass)
create or replace function private.mgmt_report_refresh(p_tenant uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare r record; res jsonb; t0 timestamptz; k int := 0; v_user uuid;
begin
  select m.user_id into v_user from public.tenant_members m where m.tenant_id = p_tenant and m.status = 'active' order by m.created_at limit 1;
  if v_user is null then return 0; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  for r in select c.fn, c.arg from private.report_cache c where c.tenant_id = p_tenant order by c.fn, c.arg loop
    begin
      t0 := clock_timestamp();
      res := private.mgmt_report_run(p_tenant, r.fn, r.arg);
      update private.report_cache c set data = res, computed_at = now(), ms = (extract(epoch from clock_timestamp() - t0) * 1000)::int
       where c.tenant_id = p_tenant and c.fn = r.fn and c.arg = r.arg;
      k := k + 1;
    exception when others then
      raise warning 'report refresh % % %: %', p_tenant, r.fn, r.arg, sqlerrm;
    end;
  end loop;
  return k;
end $$;
revoke all on function private.mgmt_report_refresh(uuid) from public, anon, authenticated;

-- the 5-minute job: tenants marked since the last run, and any tenant whose reports were last made before today (IST)
create or replace function private.mgmt_report_refresh_due()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare t uuid;
begin
  for t in
    with d as (delete from private.report_dirty returning tenant_id)
    select tenant_id from d
    union
    select c.tenant_id from private.report_cache c
     group by c.tenant_id having min(c.computed_at at time zone 'Asia/Kolkata')::date < (now() at time zone 'Asia/Kolkata')::date
  loop
    perform private.mgmt_report_refresh(t);
  end loop;
end $$;
revoke all on function private.mgmt_report_refresh_due() from public, anon, authenticated;

-- mark a tenant: statement triggers on the data behind the reports (only tenants that have reports kept)
create or replace function private.mgmt_report_mark()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into private.report_dirty (tenant_id)
  select distinct x.tenant_id from changed x
   where x.tenant_id in (select distinct c.tenant_id from private.report_cache c)
  on conflict (tenant_id) do nothing;
  return null;
end $$;

do $$
declare tb text;
begin
  foreach tb in array array['purchases', 'subscriptions', 'subscription_payments', 'products'] loop
    if not exists (select 1 from pg_trigger where tgname = tb || '_report_mark_ins' and tgrelid = ('public.' || tb)::regclass) then
      execute format('create trigger %I after insert on public.%I referencing new table as changed for each statement execute function private.mgmt_report_mark()', tb || '_report_mark_ins', tb);
      execute format('create trigger %I after update on public.%I referencing new table as changed for each statement execute function private.mgmt_report_mark()', tb || '_report_mark_upd', tb);
      execute format('create trigger %I after delete on public.%I referencing old table as changed for each statement execute function private.mgmt_report_mark()', tb || '_report_mark_del', tb);
    end if;
  end loop;
end $$;

select cron.schedule('reports-refresh', '*/5 * * * *', 'select private.mgmt_report_refresh_due()')
 where not exists (select 1 from cron.job where jobname = 'reports-refresh');
