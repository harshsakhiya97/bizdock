-- A report can also take BizDock leads: link one or more lead tags to it, and every lead with that tag
-- (imported from a CSV / pasted list, or added any other way) is in the report too, by itself.
-- Additive only: a new column and functions; nothing is deleted.

alter table public.erp_reports add column if not exists lead_tags text[] not null default '{}';

-- link tags to a report (any report, default ones too)
create or replace function public.erp_report_set_tags(p_id uuid, p_tags text[])
returns text[]
language plpgsql security definer set search_path to ''
as $$
declare r public.erp_reports; v text[];
begin
  select * into r from public.erp_reports where id = p_id and archived_at is null;
  if r.id is null or not public.erp_can(r.tenant_id) then raise exception 'This report doesn''t exist any more.'; end if;
  select coalesce(array_agg(distinct t order by t), '{}') into v
    from (select nullif(trim(x), '') t from unnest(coalesce(p_tags, '{}')) x) s where t is not null;
  update public.erp_reports set lead_tags = v, updated_at = now() where id = p_id;
  return v;
end $$;

-- the tags leads have in a workspace, with how many leads have each (for the tag picker)
create or replace function public.erp_lead_tags(p_tenant uuid)
returns table (tag text, n bigint)
language sql stable security definer set search_path to ''
as $$
  select t, count(*) from public.leads l, unnest(l.tags) t
   where l.tenant_id = p_tenant and not l.is_archived and public.erp_can(p_tenant)
   group by t order by t
$$;

-- leads in a report by its tags: per tag, and all of them once (pride-erp, service role only)
create or replace function public.erp_report_lead_counts(p_id uuid)
returns jsonb
language sql stable security definer set search_path to ''
as $$
  with r as (select tenant_id, lead_tags from public.erp_reports where id = p_id),
  l as (select l.id, l.tags from public.leads l, r where l.tenant_id = r.tenant_id and not l.is_archived and l.tags && r.lead_tags)
  select jsonb_build_object(
    'total', (select count(*) from l),
    'tags', coalesce((select jsonb_agg(jsonb_build_object('label', t, 'n', (select count(*) from l where t = any(l.tags))) order by t) from r, unnest(r.lead_tags) t), '[]'))
$$;

grant execute on function public.erp_report_set_tags(uuid, text[]) to authenticated;
grant execute on function public.erp_lead_tags(uuid) to authenticated;
revoke all on function public.erp_report_lead_counts(uuid) from public, anon, authenticated;
grant execute on function public.erp_report_lead_counts(uuid) to service_role;
