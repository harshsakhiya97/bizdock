-- Re-run kept the lead and the form / webhook data, but not the webinar date (event_id) the run was for, so a
-- "Before / After a webinar" workflow started again had no {{webinar_start}} and its timed messages failed
-- ("webinar_start has no readable date-time"). Re-run now keeps event_id too. Same function otherwise; no data changes.
create or replace function public.workflow_rerun(p_run uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r public.workflow_runs; v_run uuid; v_payload jsonb;
begin
  select * into r from public.workflow_runs where id = p_run;
  if r.id is null then raise exception 'This run doesn''t exist any more.'; end if;
  if not exists (select 1 from public.workflows w where w.id = r.workflow_id and w.archived_at is null) then
    raise exception 'This workflow doesn''t exist any more.';
  end if;
  if not private.has_permission(r.tenant_id, 'workflows', 'edit') then raise exception 'You can''t run this workflow.'; end if;
  v_payload := coalesce(r.payload, (select s.data from public.lead_submissions s where s.id = r.submission_id));
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, is_test, test_data, payload, event_id)
  values (r.tenant_id, r.workflow_id, r.lead_id, r.is_test, r.test_data, v_payload, r.event_id)
  returning id into v_run;
  begin
    perform private.kick_workflow_runner();
  exception when others then null;
  end;
  return v_run;
end $$;
grant execute on function public.workflow_rerun(uuid) to authenticated;
