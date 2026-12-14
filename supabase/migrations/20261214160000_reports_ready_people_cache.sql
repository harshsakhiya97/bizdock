-- Reports (14 Dec 2026): everything on the report pages kept ready, the people lists too, refreshed on changes.
-- 1. More reports kept ready in private.report_cache: mgmt_prices, mgmt_ss_ic (Inner Circle per batch, ~10 s live), mgmt_mog_ss,
--    mgmt_membership. A list report (array) is returned as it is (no "_at" added inside the array).
-- 2. The people behind a number (public.mgmt_report_people) are kept too: the first open computes and stores the list
--    (private.report_people_cache); later opens read it at once. Lists opened in the last 3 days are refreshed with the reports.
-- 3. Refresh: within about a minute of a change (purchase, course access, plan, payment, product, and now a student added or
--    their name / phone / email / archive changed), and every 15 minutes in any case. One refresh at a time.
-- New table and functions only; no data is changed or removed.

create table if not exists private.report_people_cache (
  tenant_id uuid not null,
  k text not null,
  kind text, a text, b text, d_from date, d_to date,
  rows jsonb not null default '[]'::jsonb,
  n int not null default 0,
  computed_at timestamptz not null default now(),
  used_at timestamptz not null default now(),
  ms int,
  primary key (tenant_id, k)
);

create or replace function private.mgmt_report_fns()
returns text[] language sql immutable set search_path = '' as $$
  select array['mgmt_batches', 'mgmt_maa', 'mgmt_ic', 'mgmt_renewals', 'mgmt_growth', 'mgmt_product', 'mgmt_group',
               'mgmt_x_batches', 'mgmt_x_maa', 'mgmt_x_ic', 'mgmt_x_renewals', 'mgmt_x_growth', 'mgmt_x_product', 'mgmt_x_group', 'mgmt_leads',
               'mgmt_mog_after', 'mgmt_ss_academy', 'mgmt_prices', 'mgmt_ss_ic', 'mgmt_mog_ss', 'mgmt_membership']
$$;

create or replace function public.mgmt_report(p_tenant uuid, p_fn text, p_arg text default '')
returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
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
  return case when jsonb_typeof(res) = 'object' then res || jsonb_build_object('_at', v_at) else res end;
end $$;

-- one people list, computed (as the person asking, so its own checks apply) and stored
create or replace function private.mgmt_people_store(p_tenant uuid, p_k text, p_kind text, p_a text, p_b text, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t0 timestamptz := clock_timestamp(); v jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(x) order by x.o), '[]'::jsonb) into v
    from (select r.*, row_number() over () o from public.mgmt_report_people(p_tenant, p_kind, p_a, p_b, p_from, p_to) r) x;
  insert into private.report_people_cache (tenant_id, k, kind, a, b, d_from, d_to, rows, n, computed_at, used_at, ms)
  values (p_tenant, p_k, p_kind, p_a, p_b, p_from, p_to, v, jsonb_array_length(v), now(), now(), (extract(epoch from clock_timestamp() - t0) * 1000)::int)
  on conflict (tenant_id, k) do update set rows = excluded.rows, n = excluded.n, computed_at = excluded.computed_at, ms = excluded.ms;
  return v;
end $$;

-- the people behind a number, from the stored list when there is one (same columns as public.mgmt_report_people)
create or replace function public.mgmt_report_people_fast(p_tenant uuid, p_kind text, p_a text default null, p_b text default null, p_from date default null, p_to date default null)
returns table(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text)
language plpgsql security definer set search_path = '' set statement_timeout = '120s' as $$
declare v_k text := jsonb_build_array(p_kind, p_a, p_b, p_from, p_to)::text; v jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  update private.report_people_cache c set used_at = now() where c.tenant_id = p_tenant and c.k = v_k returning c.rows into v;
  if v is null then v := private.mgmt_people_store(p_tenant, v_k, p_kind, p_a, p_b, p_from, p_to); end if;
  return query
    select x.lead_id, x.name, x.phone, x.email, x.d, x.amount, x.info
      from jsonb_to_recordset(v) as x(lead_id uuid, name text, phone text, email text, d date, amount numeric, info text, o bigint)
     order by x.o;
end $$;
grant execute on function public.mgmt_report_people_fast(uuid, text, text, text, date, date) to authenticated;

-- refresh one workspace: its ready reports, then its people lists opened in the last 3 days (stalest first, about 2 minutes at most)
create or replace function private.mgmt_report_refresh(p_tenant uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; res jsonb; t0 timestamptz; k int := 0; v_user uuid; t_start timestamptz := clock_timestamp();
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
  t_start := clock_timestamp();
  for r in select c.k, c.kind, c.a, c.b, c.d_from, c.d_to from private.report_people_cache c
            where c.tenant_id = p_tenant and c.used_at > now() - interval '3 days' order by c.computed_at loop
    exit when clock_timestamp() - t_start > interval '2 minutes';
    begin
      perform private.mgmt_people_store(p_tenant, r.k, r.kind, r.a, r.b, r.d_from, r.d_to);
      k := k + 1;
    exception when others then
      raise warning 'people refresh % %: %', p_tenant, r.k, sqlerrm;
    end;
  end loop;
  return k;
end $$;

-- every minute: workspaces with a change since the last refresh, and any whose reports are 15 minutes old; one run at a time
create or replace function private.mgmt_report_refresh_due()
returns void language plpgsql security definer set search_path = '' as $$
declare t uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('mgmt_report_refresh_due')) then return; end if;
  for t in
    with d as (delete from private.report_dirty returning tenant_id)
    select tenant_id from d
    union
    select c.tenant_id from private.report_cache c group by c.tenant_id having min(c.computed_at) < now() - interval '15 minutes'
  loop
    perform private.mgmt_report_refresh(t);
  end loop;
end $$;

-- a student added, or their name / phone / email / archive changed: refresh (the lists show their name and phone)
create or replace function private.mgmt_report_mark_row()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.report_cache c where c.tenant_id = new.tenant_id) then
    insert into private.report_dirty (tenant_id) values (new.tenant_id) on conflict (tenant_id) do nothing;
  end if;
  return null;
end $$;
drop trigger if exists leads_report_mark_ins on public.leads;
create trigger leads_report_mark_ins after insert on public.leads for each row execute function private.mgmt_report_mark_row();
drop trigger if exists leads_report_mark_upd on public.leads;
create trigger leads_report_mark_upd after update of first_name, last_name, phone, email, is_archived on public.leads
  for each row when (old.first_name is distinct from new.first_name or old.last_name is distinct from new.last_name or old.phone is distinct from new.phone
                     or old.email is distinct from new.email or old.is_archived is distinct from new.is_archived)
  execute function private.mgmt_report_mark_row();

-- the refresh job: every minute (was every 5)
select cron.alter_job(j.jobid, schedule := '* * * * *') from cron.job j where j.jobname = 'reports-refresh';
