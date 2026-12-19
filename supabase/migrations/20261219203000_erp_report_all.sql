-- ERP reports: a report can hold students and enquiries together (kind 'all').
-- "All database after 1 Jan 2024 (without Goregaon)" replaces the two separate ones (those are archived, not deleted).
alter table public.erp_reports drop constraint if exists erp_reports_kind_check;
alter table public.erp_reports add constraint erp_reports_kind_check check (kind in ('students', 'enquiries', 'all'));

insert into public.erp_reports (tenant_id, name, kind, filter, is_default, sort)
select 'cfdf9009-0f78-4041-83c1-1975ce98e234'::uuid, 'All database after 1 Jan 2024 (without Goregaon)', 'all', '{"since":"2024-01-01","exclude":[4]}'::jsonb, true, 1
 where not exists (select 1 from public.erp_reports r where r.tenant_id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and r.is_default and r.name = 'All database after 1 Jan 2024 (without Goregaon)');

update public.erp_reports set archived_at = now(), updated_at = now()
 where tenant_id = 'cfdf9009-0f78-4041-83c1-1975ce98e234' and is_default and archived_at is null
   and name in ('All students after 1 Jan 2024 (without Goregaon)', 'All enquiries after 1 Jan 2024 (without Goregaon)');
