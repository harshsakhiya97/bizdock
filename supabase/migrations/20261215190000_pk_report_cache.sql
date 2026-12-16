-- Reports kept ready (Parikshit's reports: rev_report, pk_*): every report and every people list is computed once,
-- stored, and read from the store after that, so a page opens at once. Kept apart from Amiett's report cache.
--  * public.pk_report(tenant, fn, arg): the stored result (computed and stored the first time it is asked for)
--  * public.pk_people_fast / public.rev_report_people_fast: the people lists, stored the same way
--  * a change to purchases, payments, products or leads marks the workspace "to refresh" (statement triggers, one cheap insert,
--    only for workspaces that have reports stored); a job every minute refreshes the marked ones, and every one every 15 minutes
--  * only reports / lists opened in the last 3 days are refreshed; one refresh at a time
-- New tables, functions, triggers and one cron job only; no data is changed or removed.

create table if not exists private.pk_cache (
  tenant_id uuid not null,
  fn text not null,
  arg text not null default '',
  data jsonb,
  computed_at timestamptz not null default now(),
  used_at timestamptz not null default now(),
  ms int,
  primary key (tenant_id, fn, arg)
);
create table if not exists private.pk_people_cache (
  tenant_id uuid not null,
  k text not null,
  fn text not null,
  args jsonb not null,
  rows jsonb not null default '[]'::jsonb,
  n int not null default 0,
  computed_at timestamptz not null default now(),
  used_at timestamptz not null default now(),
  ms int,
  primary key (tenant_id, k)
);
create table if not exists private.pk_dirty (
  tenant_id uuid primary key,
  since timestamptz not null default now()
);
revoke all on private.pk_cache, private.pk_people_cache, private.pk_dirty from public, anon, authenticated;

-- the reports that can be kept (nothing else can be run through pk_report)
create or replace function private.pk_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['rev_report', 'rev_first_day', 'pk_batches', 'pk_products', 'pk_course', 'pk_upgrades', 'pk_expiry', 'pk_growth',
               'pk_leads', 'pk_free', 'pk_membership', 'pk_value']
$$;

-- run one report (the report checks membership itself). arg: '' (no argument), one value, or 'from|to' for rev_report
create or replace function private.pk_report_run(p_tenant uuid, p_fn text, p_arg text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare res jsonb;
begin
  if not (p_fn = any (private.pk_report_fns())) then raise exception 'Unknown report %', p_fn; end if;
  if p_fn = 'rev_report' then
    select public.rev_report(p_tenant, split_part(p_arg, '|', 1)::date, split_part(p_arg, '|', 2)::date) into res;
  elsif p_fn in ('pk_batches', 'pk_course', 'pk_membership') then
    execute format('select to_jsonb(public.%I($1, $2))', p_fn) into res using p_tenant, p_arg;
  else
    execute format('select to_jsonb(public.%I($1))', p_fn) into res using p_tenant;
  end if;
  return coalesce(res, 'null'::jsonb);
end $$;
revoke all on function private.pk_report_run(uuid, text, text) from public, anon, authenticated;

-- the report for the page: the stored result, or computed now and stored
create or replace function public.pk_report(p_tenant uuid, p_fn text, p_arg text default '')
returns jsonb language plpgsql volatile security definer set search_path = '' set statement_timeout to '60s' as $$
declare res jsonb; t0 timestamptz := clock_timestamp(); v_found boolean;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  if not (p_fn = any (private.pk_report_fns())) then raise exception 'Unknown report %', p_fn; end if;
  update private.pk_cache c set used_at = now() where c.tenant_id = p_tenant and c.fn = p_fn and c.arg = coalesce(p_arg, '')
    returning c.data into res;
  v_found := found;
  if not v_found then
    res := private.pk_report_run(p_tenant, p_fn, coalesce(p_arg, ''));
    insert into private.pk_cache (tenant_id, fn, arg, data, computed_at, used_at, ms)
    values (p_tenant, p_fn, coalesce(p_arg, ''), res, now(), now(), (extract(epoch from clock_timestamp() - t0) * 1000)::int)
    on conflict (tenant_id, fn, arg) do update set data = excluded.data, computed_at = excluded.computed_at, used_at = excluded.used_at, ms = excluded.ms;
  end if;
  return res;
end $$;
revoke all on function public.pk_report(uuid, text, text) from public, anon;
grant execute on function public.pk_report(uuid, text, text) to authenticated;

-- one people list, computed and stored. fn: pk_people (args kind, a, b) or rev_report_people (args from, to, dim, key)
create or replace function private.pk_people_store(p_tenant uuid, p_k text, p_fn text, p_args jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t0 timestamptz := clock_timestamp(); v jsonb;
begin
  if p_fn = 'pk_people' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.o), '[]'::jsonb) into v
      from (select r.*, row_number() over () o from public.pk_people(p_tenant, p_args->>0, p_args->>1, p_args->>2) r) x;
  elsif p_fn = 'rev_report_people' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.o), '[]'::jsonb) into v
      from (select r.*, row_number() over () o from public.rev_report_people(p_tenant, (p_args->>0)::date, (p_args->>1)::date, p_args->>2, p_args->>3) r) x;
  else
    raise exception 'Unknown list %', p_fn;
  end if;
  insert into private.pk_people_cache (tenant_id, k, fn, args, rows, n, computed_at, used_at, ms)
  values (p_tenant, p_k, p_fn, p_args, v, jsonb_array_length(v), now(), now(), (extract(epoch from clock_timestamp() - t0) * 1000)::int)
  on conflict (tenant_id, k) do update set rows = excluded.rows, n = excluded.n, computed_at = excluded.computed_at, ms = excluded.ms;
  return v;
end $$;
revoke all on function private.pk_people_store(uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function private.pk_people_read(p_tenant uuid, p_fn text, p_args jsonb)
returns table(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql volatile security definer set search_path = '' as $$
declare v_k text := p_fn || ':' || p_args::text; v jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  update private.pk_people_cache c set used_at = now() where c.tenant_id = p_tenant and c.k = v_k returning c.rows into v;
  if v is null then v := private.pk_people_store(p_tenant, v_k, p_fn, p_args); end if;
  return query
    select x.lead_id, x.name, x.phone, x.email, x.d, x.amount, x.info
      from jsonb_to_recordset(v) as x(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text, o bigint)
     order by x.o;
end $$;
revoke all on function private.pk_people_read(uuid, text, jsonb) from public, anon, authenticated;

-- the people behind a number, from the stored list (same columns as pk_people / rev_report_people)
create or replace function public.pk_people_fast(p_tenant uuid, p_kind text, p_a text, p_b text)
returns table(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language sql volatile security definer set search_path = '' set statement_timeout to '60s' as $$
  select * from private.pk_people_read(p_tenant, 'pk_people', jsonb_build_array(p_kind, p_a, p_b))
$$;
grant execute on function public.pk_people_fast(uuid, text, text, text) to authenticated;

create or replace function public.rev_report_people_fast(p_tenant uuid, p_from date, p_to date, p_dim text, p_key text)
returns table(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language sql volatile security definer set search_path = '' set statement_timeout to '60s' as $$
  select * from private.pk_people_read(p_tenant, 'rev_report_people', jsonb_build_array(p_from, p_to, p_dim, p_key))
$$;
grant execute on function public.rev_report_people_fast(uuid, date, date, text, text) to authenticated;

-- refresh one workspace (as one of its active members, so the reports' own checks pass):
-- the reports, then the people lists, opened in the last 3 days (stalest first, about 2 minutes at most)
create or replace function private.pk_refresh(p_tenant uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare r record; res jsonb; t0 timestamptz; k int := 0; v_user uuid; t_start timestamptz := clock_timestamp();
begin
  select m.user_id into v_user from public.tenant_members m where m.tenant_id = p_tenant and m.status = 'active' order by m.created_at limit 1;
  if v_user is null then return 0; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  for r in select c.fn, c.arg from private.pk_cache c where c.tenant_id = p_tenant and c.used_at > now() - interval '3 days' order by c.computed_at loop
    exit when clock_timestamp() - t_start > interval '2 minutes';
    begin
      t0 := clock_timestamp();
      res := private.pk_report_run(p_tenant, r.fn, r.arg);
      update private.pk_cache c set data = res, computed_at = now(), ms = (extract(epoch from clock_timestamp() - t0) * 1000)::int
       where c.tenant_id = p_tenant and c.fn = r.fn and c.arg = r.arg;
      k := k + 1;
    exception when others then
      raise warning 'pk report refresh % % %: %', p_tenant, r.fn, r.arg, sqlerrm;
    end;
  end loop;
  t_start := clock_timestamp();
  for r in select c.k, c.fn, c.args from private.pk_people_cache c where c.tenant_id = p_tenant and c.used_at > now() - interval '3 days' order by c.computed_at loop
    exit when clock_timestamp() - t_start > interval '2 minutes';
    begin
      perform private.pk_people_store(p_tenant, r.k, r.fn, r.args);
      k := k + 1;
    exception when others then
      raise warning 'pk people refresh % %: %', p_tenant, r.k, sqlerrm;
    end;
  end loop;
  return k;
end $$;
revoke all on function private.pk_refresh(uuid) from public, anon, authenticated;

-- every minute: workspaces changed since the last run, and any whose reports are 15 minutes old; one run at a time
create or replace function private.pk_refresh_due()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare t uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('pk_refresh_due')) then return; end if;
  for t in
    with d as (delete from private.pk_dirty returning tenant_id)
    select tenant_id from d
    union
    select c.tenant_id from private.pk_cache c where c.used_at > now() - interval '3 days'
     group by c.tenant_id having min(c.computed_at) < now() - interval '15 minutes'
  loop
    perform private.pk_refresh(t);
  end loop;
end $$;
revoke all on function private.pk_refresh_due() from public, anon, authenticated;

-- mark a workspace: statement triggers on the data behind the reports (only workspaces that have reports stored)
create or replace function private.pk_mark()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into private.pk_dirty (tenant_id)
  select distinct x.tenant_id from changed x
   where x.tenant_id in (select distinct c.tenant_id from private.pk_cache c)
  on conflict (tenant_id) do nothing;
  return null;
end $$;

do $$
declare tb text;
begin
  foreach tb in array array['purchases', 'purchase_payments', 'products', 'leads'] loop
    if not exists (select 1 from pg_trigger where tgname = tb || '_pk_mark_ins' and tgrelid = ('public.' || tb)::regclass) then
      execute format('create trigger %I after insert on public.%I referencing new table as changed for each statement execute function private.pk_mark()', tb || '_pk_mark_ins', tb);
      execute format('create trigger %I after update on public.%I referencing new table as changed for each statement execute function private.pk_mark()', tb || '_pk_mark_upd', tb);
      execute format('create trigger %I after delete on public.%I referencing old table as changed for each statement execute function private.pk_mark()', tb || '_pk_mark_del', tb);
    end if;
  end loop;
end $$;

select cron.schedule('pk-reports-refresh', '* * * * *', 'select private.pk_refresh_due()')
 where not exists (select 1 from cron.job where jobname = 'pk-reports-refresh');
