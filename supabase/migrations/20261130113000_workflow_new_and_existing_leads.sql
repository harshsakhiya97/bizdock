-- Workflows: "New leads" (lead_added) now actually starts runs, and "Existing leads" (existing_leads) starts once,
-- by hand, for every lead of a group (bought a course / didn't). Applied live 30 Nov 2026.
alter table public.workflows drop constraint if exists workflows_trigger_type_check;
alter table public.workflows add constraint workflows_trigger_type_check
  check (trigger_type in ('form_submitted', 'lead_added', 'existing_leads', 'stage_changed', 'tag_added', 'before_event', 'after_event', 'webhook_call'));

create or replace function private.start_lead_added_workflows() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  begin
    insert into public.workflow_runs (tenant_id, workflow_id, lead_id)
    select new.tenant_id, w.id, new.id
      from public.workflows w
      cross join lateral (select n.value -> 'data' as d from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1) t
     where w.tenant_id = new.tenant_id and w.is_active and w.archived_at is null
       and w.trigger_type = 'lead_added'
       and (w.funnel_id is null or w.funnel_id = new.funnel_id)
       and case coalesce(t.d ->> 'source', 'any')
             when 'form' then new.webhook_id is not null or new.sheet_id is not null or new.landing_page_id is not null
             when 'manual' then new.created_by is not null and new.webhook_id is null and new.sheet_id is null
             when 'import' then new.created_by is null and new.webhook_id is null and new.sheet_id is null and new.landing_page_id is null
             else true end;
    get diagnostics v_count = row_count;
    if v_count > 0 then
      begin perform private.kick_workflow_runner(); exception when others then null; end;
    end if;
  exception when others then
    null; -- a workflow problem never stops a lead from being saved
  end;
  return null;
end $$;
drop trigger if exists leads_start_lead_added_workflows on public.leads;
create trigger leads_start_lead_added_workflows after insert on public.leads
  for each row execute function private.start_lead_added_workflows();

create or replace function private.existing_leads_of(p_tenant uuid, p_audience text)
returns table (lead_id uuid) language sql stable security definer set search_path = '' as $$
  with cfg as (select exists (select 1 from public.tenants t where t.id = p_tenant and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))) any_buy)
  select l.id from public.leads l
    left join public.lead_totals x on x.lead_id = l.id
    cross join cfg
   where l.tenant_id = p_tenant and not l.is_archived
     and case coalesce(p_audience, 'all')
           when 'students' then coalesce(x.paid, 0) > 0 or (cfg.any_buy and coalesce(x.purchases, 0) > 0)
           when 'leads' then not (coalesce(x.paid, 0) > 0 or (cfg.any_buy and coalesce(x.purchases, 0) > 0))
           else true end
$$;

create or replace function public.workflow_existing_count(p_workflow uuid, p_audience text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workflows; v_total int; v_done int;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or not private.has_permission(w.tenant_id, 'workflows', 'view') then return jsonb_build_object('total', 0, 'started', 0); end if;
  select count(*) into v_total from private.existing_leads_of(w.tenant_id, p_audience);
  select count(distinct r.lead_id) into v_done from public.workflow_runs r where r.workflow_id = w.id and not r.is_test;
  return jsonb_build_object('total', v_total, 'started', v_done);
end $$;

create or replace function public.workflow_start_existing(p_workflow uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare w public.workflows; v_audience text; v_count int;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or w.archived_at is not null then raise exception 'This workflow doesn''t exist any more.'; end if;
  if not private.has_permission(w.tenant_id, 'workflows', 'edit') then raise exception 'You can''t run this workflow.'; end if;
  if w.trigger_type <> 'existing_leads' then raise exception 'Only an "Existing leads" workflow can be started this way.'; end if;
  if not w.is_active then raise exception 'Turn the workflow On first.'; end if;
  select n.value -> 'data' ->> 'audience' into v_audience from jsonb_array_elements(w.nodes) n where n.value ->> 'id' = 'trigger' limit 1;
  insert into public.workflow_runs (tenant_id, workflow_id, lead_id)
  select w.tenant_id, w.id, e.lead_id
    from private.existing_leads_of(w.tenant_id, v_audience) e
   where not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.lead_id = e.lead_id and not r.is_test);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
  return v_count;
end $$;
grant execute on function public.workflow_existing_count(uuid, text) to authenticated;
grant execute on function public.workflow_start_existing(uuid) to authenticated;
