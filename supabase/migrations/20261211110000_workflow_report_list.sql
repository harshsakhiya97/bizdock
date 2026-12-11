-- Workflows: new trigger "People from a report list" (trigger_type 'report_list').
-- The trigger box holds the list: a named list from the catalog ({"key": ...}) or the exact list behind a report number
-- ({"kind","a","b","from","to","title"}, same as public.mgmt_report_people). While the workflow is On:
--   everyone in the list gets a run (once per workflow), people who come into the list later join within 5 minutes,
--   and a person who leaves the list (e.g. bought the course we pitched) has their unfinished run stopped.
-- Only adds functions and one cron job; nothing changes for workflows with other triggers.

-- allow the new trigger type (the old ones stay allowed)
alter table public.workflows drop constraint if exists workflows_trigger_type_check;
alter table public.workflows add constraint workflows_trigger_type_check
  check (trigger_type = any (array['form_submitted', 'lead_added', 'existing_leads', 'stage_changed', 'tag_added', 'before_event', 'after_event', 'webhook_call', 'report_list']));

-- the named lists: key, group, name (what the client's team picks in the trigger box)
create or replace function private.mgmt_list_catalog()
returns table (key text, grp text, name text)
language sql immutable set search_path = '' as $$
  select * from (values
    ('ss_new_latest', 'Sampann Sadhana', 'New to Manifest Anything: joined the latest batch (first purchase ever)'),
    ('ss_left', 'Sampann Sadhana', 'Left: in the previous batch, not in the latest batch yet'),
    ('ss_failed_latest', 'Sampann Sadhana', 'Failed payment: tried to buy the latest batch, did not'),
    ('ss_no_maa_latest', 'Sampann Sadhana', 'In the latest batch, never took MAA'),
    ('ss_no_ic_latest', 'Sampann Sadhana', 'In the latest batch, no Inner Circle'),
    ('ss_back_latest', 'Sampann Sadhana', 'Came back: in the latest batch after skipping some batches'),
    ('ss_loyal5', 'Sampann Sadhana', 'Loyal: 5 or more batches'),
    ('mog_new_latest', 'Magic of Gratitude', 'New to Manifest Anything: joined the latest season (first purchase ever)'),
    ('mog_left', 'Magic of Gratitude', 'Left: in the previous season, not in the latest season yet'),
    ('mog_failed_latest', 'Magic of Gratitude', 'Failed payment: tried to buy the latest season, did not'),
    ('mog_free_latest', 'Magic of Gratitude', 'Paid ₹0 in the latest season'),
    ('mog_loyal5', 'Magic of Gratitude', 'Loyal: 5 or more seasons'),
    ('maa_end30', 'MAA', 'Membership ends in the next 30 days'),
    ('maa_ended', 'MAA', 'Membership ended, not renewed'),
    ('maa_no_ic', 'MAA', 'Active member without Inner Circle (offer Inner Circle)'),
    ('maa_joined_month', 'MAA', 'Joined MAA this month (welcome)'),
    ('ic_pending', 'Inner Circle', 'Payment pending'),
    ('ic_end30', 'Inner Circle', 'Membership ends in the next 30 days'),
    ('ic_ended', 'Inner Circle', 'Membership ended, not renewed'),
    ('ss6_notback', 'Expired & Renewals', 'Sampann Sadhana 6-month edition ended, did not come back'),
    ('ss1_notback', 'Expired & Renewals', 'Sampann Sadhana 1-year edition ended, did not come back'),
    ('vb_prev_not', 'Vision Board', 'Vision Board 2026 buyers who have not bought 2027'),
    ('vb_failed', 'Vision Board', 'Vision Board 2027: failed payment, did not buy'),
    ('vb_no_maa', 'Vision Board', 'Vision Board 2027 buyers not in MAA (offer the Academy)'),
    ('new_month', 'New vs Repeat', 'New customers this month (first purchase ever)'),
    ('repeat_month', 'New vs Repeat', 'Old customers who bought again this month'),
    ('sleeping', 'New vs Repeat', 'Sleeping customers: nothing bought in 6 months'),
    ('dm_new', 'Dark Meditation', 'New people: their first purchase was Dark Meditation'),
    ('dm_failed', 'Dark Meditation', 'Failed payment: tried to buy a Dark Meditation event, did not'),
    ('as_new', 'Aadhyaa Shakti', 'New people: their first purchase was Aadhyaa Shakti'),
    ('as_failed', 'Aadhyaa Shakti', 'Failed payment: tried to buy an episode, did not'),
    ('adv_failed', 'Advanced courses', 'Failed payment: tried to buy an Advanced course, did not'),
    ('leads_never', 'Leads', 'Leads who never bought anything')
  ) v(key, grp, name)
$$;

-- a list -> the people-list call (kind, a, b, from, to); "latest batch / season" and "this month" are worked out now
create or replace function private.mgmt_list_args(p_tenant uuid, p_list jsonb, out kind text, out a text, out b text, out d_from date, out d_to date)
language plpgsql stable security definer set search_path = '' as $$
declare k text := p_list ->> 'key'; v_ss int; v_mog int; v_m text := to_char(current_date, 'YYYY-MM');
begin
  if k is null then
    kind := p_list ->> 'kind'; a := p_list ->> 'a'; b := p_list ->> 'b';
    d_from := nullif(p_list ->> 'from', '')::date; d_to := nullif(p_list ->> 'to', '')::date;
    return;
  end if;
  if k like 'ss_%' and k not in ('ss6_notback', 'ss1_notback') then select max(w.batch) into v_ss from private.mgmt_batch_windows(p_tenant, 'ss') w; end if;
  if k like 'mog_%' then select max(w.batch) into v_mog from private.mgmt_batch_windows(p_tenant, 'mog') w; end if;
  select x.kind, x.a, x.b, x.f into kind, a, b, d_from from (values
    ('ss_new_latest', 'ss', v_ss::text, 'new', null::date), ('ss_left', 'ss', v_ss::text, 'dropped', null), ('ss_failed_latest', 'bx', 'ss:' || v_ss, 'failed', null),
    ('ss_no_maa_latest', 'ss', v_ss::text, 'no_academy', null), ('ss_no_ic_latest', 'ss', v_ss::text, 'no_inner', null), ('ss_back_latest', 'ss', v_ss::text, 'other_old_back', null),
    ('ss_loyal5', 'bx', 'ss', 'loyal5', null),
    ('mog_new_latest', 'mog', v_mog::text, 'new', null), ('mog_left', 'mog', v_mog::text, 'dropped', null), ('mog_failed_latest', 'bx', 'mog:' || v_mog, 'failed', null),
    ('mog_free_latest', 'bx', 'mog:' || v_mog, 'free', null), ('mog_loyal5', 'bx', 'mog', 'loyal5', null),
    ('maa_end30', 'maa', 'all', 'expiring30', null), ('maa_ended', 'maa', 'all', 'ended', null), ('maa_no_ic', 'ic', 'all', 'upsell', null), ('maa_joined_month', 'maa', v_m, 'all', null),
    ('ic_pending', 'ic', 'all', 'pending', null), ('ic_end30', 'ic', 'all', 'expiring30', null), ('ic_ended', 'ic', 'all', 'ended', null),
    ('ss6_notback', 'renew', 'ss6', 'not_back', null), ('ss1_notback', 'renew', 'ss1', 'not_back', null),
    ('vb_prev_not', 'px', 'VISION BOARD 2027|Power of Vision Board', 'prev_not', null), ('vb_failed', 'px', 'VISION BOARD 2027', 'failed', null),
    ('vb_no_maa', 'product', 'VISION BOARD 2027', 'no_maa', null),
    ('new_month', 'growth', v_m, 'new', null), ('repeat_month', 'growth', v_m, 'repeat', null), ('sleeping', 'gx', null, 'dormant', null),
    ('dm_new', 'group', 'dm', 'new', null), ('dm_failed', 'grx', 'dm', 'failed', null), ('as_new', 'group', 'as', 'new', null), ('as_failed', 'grx', 'as', 'failed', null),
    ('adv_failed', 'grx', 'adv', 'failed', null), ('leads_never', 'ld', null, 'never', null)
  ) x(key, kind, a, b, f) where x.key = k;
end $$;
revoke all on function private.mgmt_list_args(uuid, jsonb) from public, anon, authenticated;

-- the people in a list now (as a member of the tenant, so the reports' own checks pass)
create or replace function private.mgmt_list_people(p_tenant uuid, p_list jsonb)
returns table (lead_id uuid) language plpgsql volatile security definer set search_path = '' as $$
declare r record; v_user uuid;
begin
  select * into r from private.mgmt_list_args(p_tenant, p_list);
  if r.kind is null then return; end if;
  if auth.uid() is null or not private.is_member(p_tenant) then
    select m.user_id into v_user from public.tenant_members m where m.tenant_id = p_tenant and m.status = 'active' order by m.created_at limit 1;
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  end if;
  return query select distinct x.lead_id from public.mgmt_report_people(p_tenant, r.kind, r.a, r.b, r.d_from, r.d_to) x where x.lead_id is not null;
end $$;
revoke all on function private.mgmt_list_people(uuid, jsonb) from public, anon, authenticated;

-- for the trigger box: the named lists, and how many people a list has now
create or replace function public.mgmt_list_catalog(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return (select jsonb_agg(jsonb_build_object('key', c.key, 'group', c.grp, 'name', c.name)) from private.mgmt_list_catalog() c);
end $$;
revoke all on function public.mgmt_list_catalog(uuid) from public, anon;
grant execute on function public.mgmt_list_catalog(uuid) to authenticated;

create or replace function public.mgmt_list_count(p_tenant uuid, p_list jsonb)
returns int language plpgsql volatile security definer set search_path = '' set statement_timeout to '60s' as $$
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return (select count(*) from private.mgmt_list_people(p_tenant, p_list));
end $$;
revoke all on function public.mgmt_list_count(uuid, jsonb) from public, anon;
grant execute on function public.mgmt_list_count(uuid, jsonb) to authenticated;

-- one workflow: start everyone in the list who has no run yet; stop unfinished runs of people no longer in the list
create or replace function private.workflow_report_sync_one(p_workflow uuid, out added int, out stopped int)
language plpgsql volatile security definer set search_path = '' as $$
declare w public.workflows; v_list jsonb; v_people uuid[];
begin
  added := 0; stopped := 0;
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null or not w.is_active or w.trigger_type <> 'report_list' then return; end if;
  select n.value -> 'data' -> 'list' into v_list from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1;
  if v_list is null or jsonb_typeof(v_list) <> 'object' then return; end if;
  v_people := array(select distinct p.lead_id from private.mgmt_list_people(w.tenant_id, v_list) p);
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id)
  select w.tenant_id, w.id, x.lead_id from unnest(v_people) x(lead_id)
   where not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.lead_id = x.lead_id and not r.is_test);
  get diagnostics added = row_count;
  update public.workflow_runs r set status = 'stopped', error = 'Left the report list, so the rest is not sent.', updated_at = now()
   where r.workflow_id = w.id and not r.is_test and r.status in ('queued', 'waiting')
     and r.lead_id is not null and not (r.lead_id = any (v_people));
  get diagnostics stopped = row_count;
  if added > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
end $$;
revoke all on function private.workflow_report_sync_one(uuid) from public, anon, authenticated;

-- from the workflow page: run it now (switching the workflow On calls this, so everyone starts straight away)
create or replace function public.workflow_report_sync(p_workflow uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' set statement_timeout to '120s' as $$
declare w public.workflows; r record;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null then raise exception 'This workflow doesn''t exist any more.'; end if;
  if not private.has_permission(w.tenant_id, 'workflows', 'edit') then raise exception 'You can''t run this workflow.'; end if;
  select * into r from private.workflow_report_sync_one(p_workflow);
  return jsonb_build_object('added', r.added, 'stopped', r.stopped);
end $$;
revoke all on function public.workflow_report_sync(uuid) from public, anon;
grant execute on function public.workflow_report_sync(uuid) to authenticated;

-- every 5 minutes: all report-list workflows that are On
create or replace function private.workflow_report_sync_all()
returns void language plpgsql volatile security definer set search_path = '' as $$
declare w uuid;
begin
  for w in select x.id from public.workflows x where x.trigger_type = 'report_list' and x.is_active and x.archived_at is null loop
    begin
      perform private.workflow_report_sync_one(w);
    exception when others then
      raise warning 'report list workflow %: %', w, sqlerrm;
    end;
  end loop;
end $$;
revoke all on function private.workflow_report_sync_all() from public, anon, authenticated;

select cron.schedule('report-list-workflows', '2-59/5 * * * *', 'select private.workflow_report_sync_all()')
 where not exists (select 1 from cron.job where jobname = 'report-list-workflows');
