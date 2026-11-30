-- "Existing leads": any course, or one course — bought it (students) / didn't buy it (leads). Applied live 30 Nov 2026.
drop function if exists public.workflow_existing_count(uuid, text);
drop function if exists private.existing_leads_of(uuid, text);

create or replace function private.existing_leads_of(p_tenant uuid, p_audience text, p_course uuid default null)
returns table (lead_id uuid) language sql stable security definer set search_path = '' as $$
  with cfg as (select exists (select 1 from public.tenants t where t.id = p_tenant and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}'))) any_buy),
  bought as (
    select l.id, case
             when p_course is not null then exists (select 1 from public.purchases p where p.lead_id = l.id and p.product_id = p_course and p.status = 'active'
                                                     and (p.paid_amount > 0 or (select any_buy from cfg)))
             else coalesce(x.paid, 0) > 0 or ((select any_buy from cfg) and coalesce(x.purchases, 0) > 0) end as yes
      from public.leads l left join public.lead_totals x on x.lead_id = l.id
     where l.tenant_id = p_tenant and not l.is_archived)
  select b.id from bought b
   where case coalesce(p_audience, 'all') when 'students' then b.yes when 'leads' then not b.yes else true end
$$;

create or replace function public.workflow_existing_count(p_workflow uuid, p_audience text, p_course uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare w public.workflows; v_total int; v_done int;
begin
  select * into w from public.workflows where id = p_workflow;
  if w.id is null or not private.has_permission(w.tenant_id, 'workflows', 'view') then return jsonb_build_object('total', 0, 'started', 0); end if;
  select count(*) into v_total from private.existing_leads_of(w.tenant_id, p_audience, p_course);
  select count(distinct r.lead_id) into v_done from public.workflow_runs r where r.workflow_id = w.id and not r.is_test;
  return jsonb_build_object('total', v_total, 'started', v_done);
end $$;
grant execute on function public.workflow_existing_count(uuid, text, uuid) to authenticated;

create or replace function public.workflow_start_existing(p_workflow uuid)
returns int language plpgsql security definer set search_path = '' as $$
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
    from private.existing_leads_of(w.tenant_id, d ->> 'audience', nullif(d ->> 'course_id', '')::uuid) e
   where not exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and r.lead_id = e.lead_id and not r.is_test);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    begin perform private.kick_workflow_runner(); exception when others then null; end;
  end if;
  return v_count;
end $$;
