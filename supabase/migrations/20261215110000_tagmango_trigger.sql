-- Workflows: a "TagMango" trigger. TagMango sends each event to BizDock as it happens (Platform Integrations
-- webhooks → the tagmango function), which starts the workflows of that event (and course, if one is picked).
-- Trigger data: { event: 'tagmango', tm_event, course_id?, course_name? }
--   tm_event: order_completed · order_initiated · order_failed · recurring · refund · user_signup · free_signup ·
--             lead_capture · course_progress · course_completed · webinar_attended · subscription_expired

alter table public.workflows drop constraint if exists workflows_trigger_type_check;
alter table public.workflows add constraint workflows_trigger_type_check check (trigger_type = any (array[
  'form_submitted', 'lead_added', 'existing_leads', 'stage_changed', 'tag_added', 'before_event', 'after_event',
  'webhook_call', 'report_list', 'tagmango']));

-- a TagMango event for a person: one run of every live workflow for that event (and course) → how many started
create or replace function public.tagmango_start_workflows(p_tenant uuid, p_event text, p_lead uuid, p_mango text, p_course text, p_payload jsonb)
returns integer language plpgsql security definer set search_path to '' as $$
declare v_count int;
begin
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id, payload)
  select p_tenant, w.id, p_lead, coalesce(p_payload, '{}')
    from public.workflows w
    cross join lateral (select n.value -> 'data' as d from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1) t
   where w.tenant_id = p_tenant and w.is_active and w.archived_at is null
     and w.trigger_type = 'tagmango'
     and t.d ->> 'tm_event' = p_event
     and (coalesce(t.d ->> 'course_id', '') = ''
          or exists (select 1 from public.products pr
                      where pr.id::text = t.d ->> 'course_id'
                        and ((p_mango is not null and pr.external_ref = p_mango)
                             or (p_course is not null and lower(trim(pr.name)) = lower(trim(p_course))))));
  get diagnostics v_count = row_count;
  if v_count > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
  return v_count;
end $$;
revoke all on function public.tagmango_start_workflows(uuid, text, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.tagmango_start_workflows(uuid, text, uuid, text, text, jsonb) to service_role;
