-- Amiett lists: every filter can take several values. Each list function gets array parameters next to the
-- single ones (which keep working, so the live app is fine until it's deployed). Only Amiett uses these four.
create or replace function private.patch_fn(p_sig text, p_drop text, p_pairs text[]) returns void
language plpgsql set search_path to '' as $$
declare d text := pg_get_functiondef(p_sig::regprocedure); i int;
begin
  for i in 1 .. array_length(p_pairs, 1) / 2 loop
    if position(p_pairs[2 * i - 1] in d) = 0 then raise exception '%: text not found: %', p_sig, p_pairs[2 * i - 1]; end if;
    d := replace(d, p_pairs[2 * i - 1], p_pairs[2 * i]);
  end loop;
  execute 'drop function ' || p_drop;
  execute d;
end $$;

select private.patch_fn(
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean)',
  'public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean)',
  array[
    'p_archived boolean DEFAULT false)',
    'p_archived boolean DEFAULT false, p_sources uuid[] DEFAULT NULL::uuid[], p_owners uuid[] DEFAULT NULL::uuid[], p_temps text[] DEFAULT NULL::text[], p_courses uuid[] DEFAULT NULL::uuid[])',
    '       and (p_source is null or b.source_id = p_source)',
    '       and (p_source is null or b.source_id = p_source)
       and (coalesce(cardinality(p_sources), 0) = 0 or b.source_id = any (p_sources))',
    '       and (p_owner is null or b.owner_id = p_owner)',
    '       and (p_owner is null or b.owner_id = p_owner)
       and (coalesce(cardinality(p_owners), 0) = 0 or b.owner_id = any (p_owners))',
    '       and (p_temp is null or (p_temp = ''none'' and b.temperature is null) or b.temperature = p_temp)',
    '       and (p_temp is null or (p_temp = ''none'' and b.temperature is null) or b.temperature = p_temp)
       and (coalesce(cardinality(p_temps), 0) = 0 or (''none'' = any (p_temps) and b.temperature is null) or b.temperature = any (p_temps))',
    '       and (p_course is null or exists (select 1 from public.purchases p where p.lead_id = b.id and p.product_id = p_course and p.status = ''active''))',
    '       and (p_course is null or exists (select 1 from public.purchases p where p.lead_id = b.id and p.product_id = p_course and p.status = ''active''))
       and (coalesce(cardinality(p_courses), 0) = 0 or exists (select 1 from public.purchases p where p.lead_id = b.id and p.product_id = any (p_courses) and p.status = ''active''))'
  ]);

select private.patch_fn(
  'public.purchases_page(uuid,text,text,uuid,date,date,integer,integer,text)',
  'public.purchases_page(uuid,text,text,uuid,date,date,integer,integer,text)',
  array[
    'p_sort text DEFAULT NULL::text)',
    'p_sort text DEFAULT NULL::text, p_sources text[] DEFAULT NULL::text[], p_courses uuid[] DEFAULT NULL::uuid[])',
    '       and (p_course is null or p.product_id = p_course)',
    '       and (p_course is null or p.product_id = p_course)
       and (coalesce(cardinality(p_courses), 0) = 0 or p.product_id = any (p_courses))',
    '       and (p_source is null or p_source = private.purchase_kind(p.external_ref, p.created_by, p.tm_pushed_at))',
    '       and (p_source is null or p_source = private.purchase_kind(p.external_ref, p.created_by, p.tm_pushed_at))
       and (coalesce(cardinality(p_sources), 0) = 0 or private.purchase_kind(p.external_ref, p.created_by, p.tm_pushed_at) = any (p_sources))'
  ]);

select private.patch_fn(
  'public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text)',
  'public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text)',
  array[
    'p_sort text DEFAULT NULL::text)',
    'p_sort text DEFAULT NULL::text, p_statuses text[] DEFAULT NULL::text[])',
    '       and (p_status is null or pp.status = p_status)',
    '       and (p_status is null or pp.status = p_status)
       and (coalesce(cardinality(p_statuses), 0) = 0 or pp.status = any (p_statuses))'
  ]);

select private.patch_fn(
  'public.tm_payments_page(uuid,text,date,date,uuid,text,integer,integer,text)',
  'public.tm_payments_page(uuid,text,date,date,uuid,text,integer,integer,text)',
  array[
    'p_sort text DEFAULT NULL::text)',
    'p_sort text DEFAULT NULL::text, p_courses uuid[] DEFAULT NULL::uuid[], p_statuses text[] DEFAULT NULL::text[])',
    '       and (p_course is null or p.product_id = p_course)',
    '       and (p_course is null or p.product_id = p_course)
       and (coalesce(cardinality(p_courses), 0) = 0 or p.product_id = any (p_courses))
       and (coalesce(cardinality(p_statuses), 0) = 0
            or (''paid'' = any (p_statuses) and coalesce(p.refund_amount, 0) = 0)
            or (''refunded'' = any (p_statuses) and coalesce(p.refund_amount, 0) > 0))'
  ]);

grant execute on function public.leads_page(uuid,text,text,uuid,uuid,text,date,date,uuid,text,integer,integer,uuid,uuid,boolean,uuid[],uuid[],text[],uuid[]) to anon, authenticated, service_role;
grant execute on function public.purchases_page(uuid,text,text,uuid,date,date,integer,integer,text,text[],uuid[]) to anon, authenticated, service_role;
grant execute on function public.tm_payment_rows(uuid,text,date,date,text,integer,integer,text,text[]) to anon, authenticated, service_role;
grant execute on function public.tm_payments_page(uuid,text,date,date,uuid,text,integer,integer,text,uuid[],text[]) to anon, authenticated, service_role;
