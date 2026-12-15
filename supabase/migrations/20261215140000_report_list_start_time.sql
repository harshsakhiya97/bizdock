-- Workflows, trigger "People from a report list": an optional start time (trigger box data.start_at, a timestamp).
-- Before that time nobody starts (not when the workflow is switched On, not by "Check the list now", not by the
-- 5-minute job); from that time on it works as before (the 5-minute job picks it up within 5 minutes).
-- Workflows without a start time behave exactly as before. Only replaces two functions; no data changes.

create or replace function private.workflow_report_start_at(p_workflow uuid)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select nullif(n.value -> 'data' ->> 'start_at', '')::timestamptz
    from public.workflows w, jsonb_array_elements(w.nodes) n
   where w.id = p_workflow and n.value ->> 'id' = 'trigger'
   limit 1
$$;
revoke all on function private.workflow_report_start_at(uuid) from public, anon, authenticated;

-- one workflow: start everyone in the list who has no run yet; stop unfinished runs of people no longer in the list
create or replace function private.workflow_report_sync_one(p_workflow uuid, out added int, out stopped int)
language plpgsql volatile security definer set search_path = '' as $$
declare w public.workflows; v_list jsonb; v_people uuid[]; v_start timestamptz;
begin
  added := 0; stopped := 0;
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null or not w.is_active or w.trigger_type <> 'report_list' then return; end if;
  -- not yet: waits for its start time
  begin v_start := private.workflow_report_start_at(p_workflow); exception when others then v_start := null; end;
  if v_start is not null and v_start > now() then return; end if;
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

-- from the workflow page: run it now; before the start time it starts nobody and says when it will
create or replace function public.workflow_report_sync(p_workflow uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' set statement_timeout to '120s' as $$
declare w public.workflows; r record; v_start timestamptz;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null then raise exception 'This workflow doesn''t exist any more.'; end if;
  if not private.has_permission(w.tenant_id, 'workflows', 'edit') then raise exception 'You can''t run this workflow.'; end if;
  begin v_start := private.workflow_report_start_at(p_workflow); exception when others then v_start := null; end;
  if v_start is not null and v_start > now() then
    return jsonb_build_object('added', 0, 'stopped', 0, 'starts_at', v_start);
  end if;
  select * into r from private.workflow_report_sync_one(p_workflow);
  return jsonb_build_object('added', r.added, 'stopped', r.stopped);
end $$;
revoke all on function public.workflow_report_sync(uuid) from public, anon;
grant execute on function public.workflow_report_sync(uuid) to authenticated;
