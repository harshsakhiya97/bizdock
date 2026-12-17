-- Tag filter counts per page: Leads page counts only leads, Students page only students.
create or replace function public.lead_tag_counts(p_tenant uuid, p_mode text)
returns table(tag text, n bigint) language plpgsql stable security definer set search_path = public as $$
declare
  v_any_buy boolean := exists (select 1 from public.tenants t where t.id = p_tenant and 'courses-from-tagmango' = any (coalesce(t.extra_pages, '{}')));
begin
  if not (private.is_member(p_tenant) or private.is_platform_owner()) then raise exception 'Not allowed'; end if;
  return query
  select x.t, count(*) from public.leads l
    left join public.lead_totals lt on lt.lead_id = l.id, unnest(l.tags) x(t)
   where l.tenant_id = p_tenant and not l.is_archived and coalesce(cardinality(l.tags), 0) > 0
     and case when p_mode = 'students' then (coalesce(lt.paid, 0) > 0 or (v_any_buy and coalesce(lt.purchases, 0) > 0))
              else not (coalesce(lt.paid, 0) > 0 or (v_any_buy and coalesce(lt.purchases, 0) > 0)) end
   group by x.t order by count(*) desc, x.t;
end $$;
grant execute on function public.lead_tag_counts(uuid, text) to authenticated;
