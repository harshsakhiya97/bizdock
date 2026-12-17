-- Management reports: skip TagMango's free included services (notes "Included free on TagMango", e.g. "Dr Amiett Kumar- Community",
-- synced for 18,115 people on 9 Dec). They aren't courses: they made everyone look like they bought "another course" and
-- counted as a purchase in New vs Repeat.
create or replace function private.mgmt_people(p_tenant uuid)
returns table (lead_id uuid, first_date date, academy_first date, other_course boolean)
language sql stable security definer set search_path = '' as $$
  select pu.lead_id, min(pu.purchase_date),
         min(pu.purchase_date) filter (where pr.course_group = 'Academy'),
         bool_or(coalesce(pr.course_group, '') <> 'Sampann Sadhana')
    from public.purchases pu left join public.products pr on pr.id = pu.product_id
   where pu.tenant_id = p_tenant and pu.status = 'active' and coalesce(pu.access_kind, 'course') = 'course' and pu.lead_id is not null
     and coalesce(pu.notes, '') not ilike 'Included free on TagMango%'
   group by pu.lead_id
$$;
revoke all on function private.mgmt_people(uuid) from public, anon, authenticated;

do $$
declare d text;
begin
  d := pg_get_functiondef('public.mgmt_growth(uuid)'::regprocedure);
  if position('Included free' in d) = 0 then
    d := replace(d, E'and pu.lead_id is not null\n       and pu.purchase_date >= m0)',
                    E'and pu.lead_id is not null\n       and pu.purchase_date >= m0 and coalesce(pu.notes, '''') not ilike ''Included free on TagMango%'')');
    if position('Included free' in d) = 0 then raise exception 'mgmt_growth: text not found'; end if;
    execute d;
  end if;
  d := pg_get_functiondef('public.mgmt_report_people(uuid,text,text,text,date,date)'::regprocedure);
  if position('Included free' in d) = 0 then
    d := replace(d, E'where p_kind = ''growth'' and pu.tenant_id = p_tenant and pu.status = ''active'' and coalesce(pu.access_kind, ''course'') = ''course''',
                    E'where p_kind = ''growth'' and pu.tenant_id = p_tenant and pu.status = ''active'' and coalesce(pu.access_kind, ''course'') = ''course''\n         and coalesce(pu.notes, '''') not ilike ''Included free on TagMango%''');
    if position('Included free' in d) = 0 then raise exception 'mgmt_report_people: text not found'; end if;
    execute d;
  end if;
end $$;
