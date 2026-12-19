-- Pride Computer Education: ERP reports (lists of ERP students / enquiries) and workflows that message them.
-- A report keeps only its name and either the ERP ids ticked on the Enquiry / Student pages, or a filter
-- (the default reports, which update themselves). Names, numbers, fees: always read live from the ERP.
-- A workflow "From a report" (trigger erp_report) runs for each person in it without making a lead
-- (the run carries the person's details in payload, like an "On webhook call" run). Additive only.

create table if not exists public.erp_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  name text not null,
  kind text not null check (kind in ('students', 'enquiries')),
  -- default reports: the filter they keep (see pride-erp); ticked reports: null
  filter jsonb,
  -- ticked reports: the ERP student_master ids
  erp_ids bigint[] not null default '{}',
  is_default boolean not null default false,
  sort integer not null default 100,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);
create index if not exists erp_reports_tenant on public.erp_reports (tenant_id) where archived_at is null;
alter table public.erp_reports enable row level security;
drop policy if exists erp_reports_read on public.erp_reports;
create policy erp_reports_read on public.erp_reports for select to authenticated using (public.erp_can(tenant_id));

-- new report, or add people to one (ids already in it are kept once)
create or replace function public.erp_report_save(p_tenant uuid, p_id uuid, p_name text, p_kind text, p_add bigint[])
returns uuid
language plpgsql security definer set search_path to ''
as $$
declare v_id uuid := p_id; r public.erp_reports;
begin
  if not public.erp_can(p_tenant) then raise exception 'Your access doesn''t include leads.'; end if;
  if v_id is null then
    if coalesce(trim(p_name), '') = '' then raise exception 'Give the report a name.'; end if;
    if p_kind not in ('students', 'enquiries') then raise exception 'Unknown list.'; end if;
    insert into public.erp_reports (tenant_id, name, kind, erp_ids, created_by)
    values (p_tenant, trim(p_name), p_kind, (select coalesce(array_agg(distinct x order by x), '{}') from unnest(coalesce(p_add, '{}')) x), private.my_member_id(p_tenant))
    returning id into v_id;
    return v_id;
  end if;
  select * into r from public.erp_reports where id = v_id and tenant_id = p_tenant and archived_at is null;
  if r.id is null then raise exception 'This report doesn''t exist any more.'; end if;
  if r.filter is not null then raise exception 'A default report fills itself; people can''t be added to it.'; end if;
  update public.erp_reports
     set erp_ids = (select coalesce(array_agg(distinct x order by x), '{}') from unnest(r.erp_ids || coalesce(p_add, '{}')) x),
         name = coalesce(nullif(trim(p_name), ''), name),
         updated_at = now()
   where id = v_id;
  return v_id;
end $$;

-- take people out of a ticked report
create or replace function public.erp_report_remove(p_id uuid, p_ids bigint[])
returns void
language plpgsql security definer set search_path to ''
as $$
declare r public.erp_reports;
begin
  select * into r from public.erp_reports where id = p_id and archived_at is null;
  if r.id is null or not public.erp_can(r.tenant_id) then raise exception 'This report doesn''t exist any more.'; end if;
  if r.filter is not null then raise exception 'A default report fills itself; people can''t be taken out of it.'; end if;
  update public.erp_reports
     set erp_ids = (select coalesce(array_agg(x order by x), '{}') from unnest(r.erp_ids) x where x <> all (coalesce(p_ids, '{}'))),
         updated_at = now()
   where id = p_id;
end $$;

-- remove a report from the lists (kept in the table, never deleted); not a default one
create or replace function public.erp_report_archive(p_id uuid)
returns void
language plpgsql security definer set search_path to ''
as $$
declare r public.erp_reports;
begin
  select * into r from public.erp_reports where id = p_id and archived_at is null;
  if r.id is null or not public.erp_can(r.tenant_id) then raise exception 'This report doesn''t exist any more.'; end if;
  if r.is_default then raise exception 'Default reports stay.'; end if;
  update public.erp_reports set archived_at = now(), updated_at = now() where id = p_id;
end $$;

-- who may start a report workflow (pride-erp checks it with the caller's token)
create or replace function public.erp_workflow_can(p_workflow uuid)
returns boolean
language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.workflows w where w.id = p_workflow and private.has_permission(w.tenant_id, 'workflows', 'edit'))
$$;

grant execute on function public.erp_report_save(uuid, uuid, text, text, bigint[]) to authenticated;
grant execute on function public.erp_report_remove(uuid, bigint[]) to authenticated;
grant execute on function public.erp_report_archive(uuid) to authenticated;
grant execute on function public.erp_workflow_can(uuid) to authenticated;

-- the new trigger
alter table public.workflows drop constraint if exists workflows_trigger_type_check;
alter table public.workflows add constraint workflows_trigger_type_check
  check (trigger_type in ('form_submitted', 'lead_added', 'existing_leads', 'stage_changed', 'tag_added', 'before_event', 'after_event', 'webhook_call', 'report_list', 'tagmango', 'erp_report'));

-- the default reports (Pride workspace), each once
insert into public.erp_reports (tenant_id, name, kind, filter, is_default, sort)
select 'cfdf9009-0f78-4041-83c1-1975ce98e234'::uuid, d.name, d.kind, d.filter, true, d.sort
  from (values
    ('Students: balance due', 'students', '{"status":"due"}'::jsonb, 10),
    ('Students: absent 30 days', 'students', '{"absent_days":30}'::jsonb, 20),
    ('Students: joined 2026', 'students', '{"year":2026}'::jsonb, 30),
    ('Students: joined 2025', 'students', '{"year":2025}'::jsonb, 31),
    ('Students: joined 2024', 'students', '{"year":2024}'::jsonb, 32),
    ('Enquiries: not converted this month', 'enquiries', '{"status":"Not Converted","this_month":true}'::jsonb, 40),
    ('Enquiries: dis satisfied', 'enquiries', '{"status":"Dis Satisfied"}'::jsonb, 50),
    ('Enquiries: not converted 2026', 'enquiries', '{"status":"Not Converted","year":2026}'::jsonb, 60),
    ('Enquiries: not converted 2025', 'enquiries', '{"status":"Not Converted","year":2025}'::jsonb, 61),
    ('Enquiries: not converted 2024', 'enquiries', '{"status":"Not Converted","year":2024}'::jsonb, 62)
  ) as d(name, kind, filter, sort)
 where exists (select 1 from public.tenants t where t.id = 'cfdf9009-0f78-4041-83c1-1975ce98e234')
   and not exists (select 1 from public.erp_reports r where r.tenant_id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and r.is_default and r.name = d.name);

-- every 15 minutes: report workflows start for people who joined a report, and stop for those who left it
create or replace function private.kick_erp_report_sync()
returns void
language sql security definer set search_path to ''
as $$
  select net.http_post(
    url := 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/pride-erp',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', public.workflow_cron_secret()),
    body := '{"action":"sync_reports","tenant_id":"cfdf9009-0f78-4041-83c1-1975ce98e234"}'::jsonb,
    timeout_milliseconds := 120000
  );
$$;
select cron.schedule('erp-report-sync', '*/15 * * * *', $c$
  select private.kick_erp_report_sync() where exists (
    select 1 from public.workflows w where w.trigger_type = 'erp_report' and w.is_active and w.archived_at is null
      and exists (select 1 from public.workflow_runs r where r.workflow_id = w.id and not r.is_test));
$c$);

-- absent: students who did attend in the last 6 months, but not in the last 30 days (not every old student)
update public.erp_reports set name = 'Students: absent 30+ days (attended in last 6 months)', filter = '{"absent_days":30,"absent_within":180}'::jsonb, updated_at = now()
 where tenant_id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and is_default and name = 'Students: absent 30 days';

-- everyone since 1 Jan 2024, without Goregaon (branch 4)
insert into public.erp_reports (tenant_id, name, kind, filter, is_default, sort)
select 'cfdf9009-0f78-4041-83c1-1975ce98e234'::uuid, d.name, d.kind, d.filter, true, d.sort
  from (values
    ('All students after 1 Jan 2024 (without Goregaon)', 'students', '{"since":"2024-01-01","exclude":[4]}'::jsonb, 5),
    ('All enquiries after 1 Jan 2024 (without Goregaon)', 'enquiries', '{"since":"2024-01-01","exclude":[4]}'::jsonb, 35)
  ) as d(name, kind, filter, sort)
 where not exists (select 1 from public.erp_reports r where r.tenant_id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and r.is_default and r.name = d.name);
