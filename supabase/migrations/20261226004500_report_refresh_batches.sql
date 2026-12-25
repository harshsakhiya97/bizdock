-- Management reports (Amiett): refreshed in small batches instead of all at once.
-- Before: reports-refresh (every 10 min) recalculated all 67 reports + up to 4 min of people lists in one transaction,
-- 5–10 min per run, so the database was busy almost all the time (25 Dec: timeouts from 8:40 PM, freeze at 11:54 PM).
-- Now, every 5 minutes, with a time budget (60 s):
--   1. only the oldest / changed reports are refreshed until the budget is used; the next run carries on
--   2. a change to the data (report_dirty) marks the tenant's reports "stale" → refreshed first, not all at once
--   3. each report is committed on its own (one slow report no longer loses the rest)
--   4. people lists only if opened in the last 2 days
-- The old private.mgmt_report_refresh_due / mgmt_report_refresh stay as they are (manual refresh, fallback).
alter table private.report_cache add column if not exists stale boolean not null default false;

create or replace procedure private.mgmt_report_refresh_batch(p_budget_s integer default 60)
language plpgsql
as $$
declare
  v_start timestamptz := clock_timestamp();
  v_budget interval := make_interval(secs => greatest(coalesce(p_budget_s, 60), 10));
  r record;
  v_user uuid;
  v_res jsonb;
  t0 timestamptz;
  n int := 0;
begin
  if not pg_try_advisory_lock(hashtext('mgmt_report_refresh_batch')) then return; end if;

  -- data changed since the last run: that tenant's reports become stale (refreshed first, over the next runs)
  with d as (delete from private.report_dirty returning tenant_id)
  update private.report_cache c set stale = true where c.tenant_id in (select tenant_id from d);
  commit;

  -- 1 + 3: reports, stale first then oldest, one transaction each, until the budget is used
  loop
    exit when clock_timestamp() - v_start > v_budget;
    select c.tenant_id, c.fn, c.arg into r
      from private.report_cache c
     where c.stale or c.computed_at < now() - interval '15 minutes'
     order by c.stale desc, c.computed_at
     limit 1;
    exit when not found;
    select m.user_id into v_user from public.tenant_members m
     where m.tenant_id = r.tenant_id and m.status = 'active' order by m.created_at limit 1;
    begin
      perform set_config('statement_timeout', '90s', true);
      perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
      t0 := clock_timestamp();
      v_res := private.mgmt_report_run(r.tenant_id, r.fn, r.arg);
      update private.report_cache c set data = v_res, computed_at = now(), stale = false,
             ms = (extract(epoch from clock_timestamp() - t0) * 1000)::int
       where c.tenant_id = r.tenant_id and c.fn = r.fn and c.arg = r.arg;
      n := n + 1;
    exception when others then
      raise warning 'report refresh % % %: %', r.tenant_id, r.fn, r.arg, sqlerrm;
      -- don't retry it straight away: it goes to the back of the line
      update private.report_cache c set computed_at = now(), stale = false
       where c.tenant_id = r.tenant_id and c.fn = r.fn and c.arg = r.arg;
    end;
    commit;
  end loop;

  -- 4: people lists opened in the last 2 days, oldest first, in what's left of the budget
  loop
    exit when clock_timestamp() - v_start > v_budget;
    select c.tenant_id, c.k, c.kind, c.a, c.b, c.d_from, c.d_to into r
      from private.report_people_cache c
     where c.used_at > now() - interval '2 days' and c.computed_at < now() - interval '30 minutes'
     order by c.computed_at
     limit 1;
    exit when not found;
    select m.user_id into v_user from public.tenant_members m
     where m.tenant_id = r.tenant_id and m.status = 'active' order by m.created_at limit 1;
    begin
      perform set_config('statement_timeout', '90s', true);
      perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
      perform private.mgmt_people_store(r.tenant_id, r.k, r.kind, r.a, r.b, r.d_from, r.d_to);
      n := n + 1;
    exception when others then
      raise warning 'people refresh % %: %', r.tenant_id, r.k, sqlerrm;
      update private.report_people_cache c set computed_at = now() where c.tenant_id = r.tenant_id and c.k = r.k;
    end;
    commit;
  end loop;

  perform pg_advisory_unlock(hashtext('mgmt_report_refresh_batch'));
end $$;

revoke all on procedure private.mgmt_report_refresh_batch(integer) from public;

-- every 5 minutes, 60 seconds each (was: every 10, then 30 minutes, all reports each time)
select cron.alter_job(35, schedule := '*/5 * * * *', command := 'call private.mgmt_report_refresh_batch(60)');
