-- Course numbers count real purchases only: TagMango manual accesses marked "subscription" or "given free" (Access review) aren't course students.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.course_report(uuid,date,date)'::regprocedure);
  if position('access_kind' in d) = 0 then
    execute replace(d, 'where x.tenant_id = p_tenant and x.product_id in (select id from p)', 'where x.tenant_id = p_tenant and x.product_id in (select id from p) and coalesce(x.access_kind, ''course'') = ''course''');
  end if;
  d := pg_get_functiondef('private.course_set_counts(uuid,uuid[],date,date)'::regprocedure);
  if position('access_kind' in d) = 0 then
    execute replace(d, 'pu.status = ''active'' and pu.product_id = any (p_ids))', 'pu.status = ''active'' and pu.product_id = any (p_ids) and coalesce(pu.access_kind, ''course'') = ''course'')');
  end if;
  d := pg_get_functiondef('public.course_group_people(uuid,text,text,text,int,int,date,date,uuid)'::regprocedure);
  if position('access_kind' in d) = 0 then
    execute replace(d, E'where pu.tenant_id = p_tenant and pu.status = ''active''\n         and (p_from is null or pu.purchase_date >= p_from)', E'where pu.tenant_id = p_tenant and pu.status = ''active'' and coalesce(pu.access_kind, ''course'') = ''course''\n         and (p_from is null or pu.purchase_date >= p_from)');
  end if;
end $$;
