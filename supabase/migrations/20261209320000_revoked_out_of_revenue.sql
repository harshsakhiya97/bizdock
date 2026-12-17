-- Revoked on TagMango: the purchase's amount leaves revenue (dashboard, course cards, course reports, services); the purchase stays
create or replace function private.tm_patch(p_fn regprocedure, p_from text, p_to text) returns void language plpgsql set search_path = '' as $$
declare d text; n text;
begin
  d := pg_get_functiondef(p_fn);
  if position(p_to in d) > 0 then return; end if;          -- already patched
  n := replace(d, p_from, p_to);
  if n = d then raise exception 'tm_patch: text not found in %', p_fn; end if;
  execute n;
end $$;

select private.tm_patch('public.course_dashboard(uuid,uuid,date,date)'::regprocedure,
  'from public.purchases pu where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.business_id = any(ok_biz)',
  'from public.purchases pu where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.tm_revoked_at is null and pu.business_id = any(ok_biz)');
select private.tm_patch('public.owner_dashboard(uuid,date,date,uuid)'::regprocedure,
  'and pu.external_ref like ''tagmango:%''',
  'and pu.external_ref like ''tagmango:%'' and pu.tm_revoked_at is null');
select private.tm_patch('public.course_report(uuid,date,date)'::regprocedure,
  'coalesce(sum(total_amount) filter (where status = ''active''), 0) revenue',
  'coalesce(sum(total_amount) filter (where status = ''active'' and tm_revoked_at is null), 0) revenue');
select private.tm_patch('private.course_set_counts(uuid,uuid[],date,date)'::regprocedure,
  'coalesce((select sum(total_amount) from s), 0)',
  'coalesce((select sum(total_amount) from s where tm_revoked_at is null), 0)');
select private.tm_patch('public.course_set_people(uuid,uuid[],text,text,integer,integer,date,date)'::regprocedure,
  'where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.product_id = any (p_ids) and coalesce(pu.access_kind, ''course'') = ''course''
         and (p_from is null or pu.purchase_date >= p_from) and (p_to is null or pu.purchase_date <= p_to)
         and (q is null',
  'where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.tm_revoked_at is null and pu.product_id = any (p_ids) and coalesce(pu.access_kind, ''course'') = ''course''
         and (p_from is null or pu.purchase_date >= p_from) and (p_to is null or pu.purchase_date <= p_to)
         and (q is null');
select private.tm_patch('public.course_group_stats(uuid,date,date)'::regprocedure,
  'where pu.tenant_id = p_tenant and pu.status = ''active''),',
  'where pu.tenant_id = p_tenant and pu.status = ''active'' and pu.tm_revoked_at is null),');
select private.tm_patch('public.tm_course_services_stats(uuid,uuid)'::regprocedure,
  'pu.status = ''active'' and pu.lead_id is not null',
  'pu.status = ''active'' and pu.tm_revoked_at is null and pu.lead_id is not null');
select private.tm_patch('public.service_stats(uuid,uuid,date,date)'::regprocedure,
  '''earnings'', (select coalesce(sum(total_amount), 0) from pu where status = ''active''),',
  '''earnings'', (select coalesce(sum(total_amount), 0) from pu where status = ''active'' and tm_revoked_at is null),');
select private.tm_patch('public.service_stats(uuid,uuid,date,date)'::regprocedure,
  '''paid'', (select coalesce(sum(paid_amount), 0) from pu where status = ''active''),',
  '''paid'', (select coalesce(sum(paid_amount), 0) from pu where status = ''active'' and tm_revoked_at is null),');
revoke all on function private.tm_patch(regprocedure, text, text) from public, anon, authenticated;
