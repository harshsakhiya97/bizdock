-- Workflows: "Selected leads" — an "Existing leads" workflow made from the leads ticked on the Leads page.
-- Its trigger keeps them: data.audience = 'picked', data.lead_ids = [...]; Start (workflow_start_existing) runs it once for each.
-- Additive only: the other audiences (students / leads / all) work exactly as before.

create or replace function private.workflow_picked_leads(w public.workflows)
returns table(lead_id uuid)
language sql stable security definer set search_path to ''
as $$
  select l.id
    from public.leads l
   where l.tenant_id = w.tenant_id and not l.is_archived
     and l.id::text in (
       select jsonb_array_elements_text(coalesce(n.value -> 'data' -> 'lead_ids', '[]'::jsonb))
         from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger')
$$;

create or replace function public.workflow_start_existing(p_workflow uuid)
returns integer
language plpgsql security definer set search_path to ''
as $function$
declare w public.workflows; d jsonb; v_count int;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null then raise exception 'This workflow doesn''t exist any more.'; end if;
  if not private.has_permission(w.tenant_id, 'workflows', 'edit') then raise exception 'You can''t run this workflow.'; end if;
  if w.trigger_type <> 'existing_leads' then raise exception 'Only an "Existing leads" workflow can be started this way.'; end if;
  if not w.is_active then raise exception 'Save the workflow and turn it On first.'; end if;
  select n.value -> 'data' into d from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1;
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id)
  select w.tenant_id, w.id, e.lead_id
    from (select x.lead_id from private.workflow_picked_leads(w) x where d ->> 'audience' = 'picked'
          union all
          select y.lead_id from private.existing_leads_of(w.tenant_id, d ->> 'audience', nullif(d ->> 'course_id', '')::uuid) y
           where coalesce(d ->> 'audience', '') <> 'picked') e
   where not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.lead_id = e.lead_id and not r.is_test);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
  return v_count;
end $function$;

create or replace function public.workflow_existing_count(p_workflow uuid, p_audience text, p_course uuid default null)
returns jsonb
language plpgsql stable security definer set search_path to ''
as $function$
declare w public.workflows; v_total int; v_done int;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or not private.has_permission(w.tenant_id, 'workflows', 'view') then return jsonb_build_object('total', 0, 'started', 0); end if;
  if p_audience = 'picked' then
    select count(*) into v_total from private.workflow_picked_leads(w);
  else
    select count(*) into v_total from private.existing_leads_of(w.tenant_id, p_audience, p_course);
  end if;
  select count(distinct r.lead_id) into v_done from public.workflow_runs r where r.workflow_id = w.id and not r.is_test;
  return jsonb_build_object('total', v_total, 'started', v_done);
end $function$;
