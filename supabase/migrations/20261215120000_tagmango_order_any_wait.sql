-- TagMango workflows: "Order: any status" (started / paid / failed, one trigger; a Switch on TagMango order sends
-- each its own message), and the Wait for payment step (a run waits for the person's order to be paid or to fail).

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
     and (t.d ->> 'tm_event' = p_event
          or (t.d ->> 'tm_event' = 'order_any' and p_event in ('order_initiated', 'order_completed', 'order_failed')))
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

-- an order of this person was paid / failed: their runs waiting in a Wait for payment step look straight away
create or replace function public.tagmango_wake_runs(p_tenant uuid, p_lead uuid)
returns integer language plpgsql security definer set search_path to '' as $$
declare v_count int;
begin
  update public.workflow_runs
     set next_at = now()
   where tenant_id = p_tenant and lead_id = p_lead and status = 'waiting' and state ? 'tm_wait';
  get diagnostics v_count = row_count;
  if v_count > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
  return v_count;
end $$;
revoke all on function public.tagmango_wake_runs(uuid, uuid) from public, anon, authenticated;
grant execute on function public.tagmango_wake_runs(uuid, uuid) to service_role;
