-- Reports: the people behind a number open at once more often.
--  · a list opened once is kept ready (refreshed in the background) for 30 days after it was last opened (was 3 days),
--    and the background refresh may spend 4 minutes a run on them (was 2); the oldest are done first
--  · opening one tab of a box (All / Active / Renewed / Ended…) gets its other tabs ready in the background:
--    mgmt_people_warm(tenant, lists) → private.report_people_queue → the cron job reports-people-warm (every minute)
--  · mgmt_people_synced: when a list was last worked out (null: never, so it's worked out now), for "Last synced …"
-- Only additions and changed functions; nothing removed.

create table if not exists private.report_people_queue (
  tenant_id uuid not null,
  k text not null,
  kind text not null, a text, b text, d_from date, d_to date,
  queued_at timestamptz not null default now(),
  primary key (tenant_id, k)
);

-- when this list was last worked out (null = not ready yet)
create or replace function public.mgmt_people_synced(p_tenant uuid, p_kind text, p_a text default null, p_b text default null, p_from date default null, p_to date default null)
returns timestamptz language plpgsql stable security definer set search_path = '' as $$
declare v_k text := jsonb_build_array(p_kind, p_a, p_b, p_from, p_to)::text; v timestamptz;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  select c.computed_at into v from private.report_people_cache c where c.tenant_id = p_tenant and c.k = v_k;
  return v;
end $$;

-- get these lists ready in the background (the ones not ready yet); p_lists = [{kind, a, b, from, to}, …]
create or replace function public.mgmt_people_warm(p_tenant uuid, p_lists jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare l jsonb; v_k text; n int := 0;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  for l in select * from jsonb_array_elements(coalesce(p_lists, '[]'::jsonb)) limit 20 loop
    v_k := jsonb_build_array(l->>'kind', l->>'a', l->>'b', nullif(l->>'from', '')::date, nullif(l->>'to', '')::date)::text;
    if exists (select 1 from private.report_people_cache c where c.tenant_id = p_tenant and c.k = v_k) then continue; end if;
    insert into private.report_people_queue (tenant_id, k, kind, a, b, d_from, d_to)
    values (p_tenant, v_k, l->>'kind', l->>'a', l->>'b', nullif(l->>'from', '')::date, nullif(l->>'to', '')::date)
    on conflict do nothing;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.mgmt_people_warm(uuid, jsonb) from public, anon;
grant execute on function public.mgmt_people_warm(uuid, jsonb) to authenticated;
revoke all on function public.mgmt_people_synced(uuid, text, text, text, date, date) from public, anon;
grant execute on function public.mgmt_people_synced(uuid, text, text, text, date, date) to authenticated;

-- the queue, oldest first, for up to 50 seconds (the reports read as a member of the workspace, as the refresh does)
create or replace function private.mgmt_people_warm_tick()
returns int language plpgsql security definer set search_path = '' as $$
declare r record; v_user uuid; t0 timestamptz := clock_timestamp(); n int := 0;
begin
  if not pg_try_advisory_xact_lock(hashtext('mgmt_people_warm_tick')) then return 0; end if;
  for r in select * from private.report_people_queue order by queued_at limit 30 loop
    exit when clock_timestamp() - t0 > interval '50 seconds';
    delete from private.report_people_queue q where q.tenant_id = r.tenant_id and q.k = r.k;
    if exists (select 1 from private.report_people_cache c where c.tenant_id = r.tenant_id and c.k = r.k) then continue; end if;
    select m.user_id into v_user from public.tenant_members m where m.tenant_id = r.tenant_id and m.status = 'active' order by m.created_at limit 1;
    if v_user is null then continue; end if;
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    begin
      perform private.mgmt_people_store(r.tenant_id, r.k, r.kind, r.a, r.b, r.d_from, r.d_to);
      -- ready, and kept fresh for 7 days; opening it keeps it fresh for 30
      update private.report_people_cache c set used_at = now() - interval '23 days' where c.tenant_id = r.tenant_id and c.k = r.k;
      n := n + 1;
    exception when others then
      raise warning 'people warm % %: %', r.tenant_id, r.k, sqlerrm;
    end;
  end loop;
  return n;
end $$;

do $$ begin
  if not exists (select 1 from cron.job where jobname = 'reports-people-warm') then
    perform cron.schedule('reports-people-warm', '* * * * *', $c$select private.mgmt_people_warm_tick() where exists (select 1 from private.report_people_queue)$c$);
  end if;
end $$;

-- the background refresh: lists opened in the last 30 days (was 3), up to 4 minutes a run (was 2), oldest first
CREATE OR REPLACE FUNCTION private.mgmt_report_refresh(p_tenant uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
            where c.tenant_id = p_tenant and c.used_at > now() - interval '30 days' order by c.computed_at loop
    exit when clock_timestamp() - t_start > interval '4 minutes';
    begin
      perform private.mgmt_people_store(p_tenant, r.k, r.kind, r.a, r.b, r.d_from, r.d_to);
      k := k + 1;
    exception when others then
      raise warning 'people refresh % %: %', p_tenant, r.k, sqlerrm;
    end;
  end loop;
  return k;
end $function$;

-- Opening a list that was synced more than 10 minutes ago: it shows at once, and is worked out again now
-- (mgmt_people_resync), then the popup reads it again
create or replace function public.mgmt_people_resync(p_tenant uuid, p_kind text, p_a text default null, p_b text default null, p_from date default null, p_to date default null)
returns int language plpgsql security definer set search_path = '' set statement_timeout = '120s' as $$
declare v_k text := jsonb_build_array(p_kind, p_a, p_b, p_from, p_to)::text; v jsonb;
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  v := private.mgmt_people_store(p_tenant, v_k, p_kind, p_a, p_b, p_from, p_to);
  update private.report_people_cache c set used_at = now() where c.tenant_id = p_tenant and c.k = v_k;
  return jsonb_array_length(v);
end $$;
revoke all on function public.mgmt_people_resync(uuid, text, text, text, date, date) from public, anon;
grant execute on function public.mgmt_people_resync(uuid, text, text, text, date, date) to authenticated;
