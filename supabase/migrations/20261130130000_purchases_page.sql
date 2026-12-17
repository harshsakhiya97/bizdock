-- Billing → Purchases: every course purchase — paid on TagMango, given by hand on TagMango (₹0), added in the CRM. Applied live 30 Nov 2026.
create index if not exists purchases_tenant_date on public.purchases (tenant_id, purchase_date desc, purchased_at desc);

create or replace function public.purchases_page(p_tenant uuid, p_q text default null, p_source text default null, p_course uuid default null,
  p_from date default null, p_to date default null, p_offset int default 0, p_limit int default 20)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_q text := nullif(lower(trim(coalesce(p_q, ''))), '');
  v_digits text := nullif(regexp_replace(coalesce(p_q, ''), '\D', '', 'g'), '');
  v_lim int := least(greatest(coalesce(p_limit, 20), 1), 200);
  res jsonb;
begin
  if not (private.is_platform_owner()
          or (private.is_member(p_tenant) and (coalesce(private.lead_scope(p_tenant), 'none') = 'all'
                                                or private.has_permission(p_tenant, 'invoices', 'view')))) then
    return jsonb_build_object('total', 0, 'rows', '[]'::jsonb, 'stats', '{}'::jsonb, 'denied', true);
  end if;
  with f as (
    select p.id, p.lead_id, p.name, p.product_id, p.purchase_date, p.purchased_at, p.total_amount, p.paid_amount, p.refund_amount,
           p.status, p.notes, p.external_ref, p.tm_status,
           case when p.external_ref like 'tagmango-manual:%' then 'given'
                when p.external_ref like 'tagmango:%' then 'tagmango'
                else 'crm' end as source,
           trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as buyer, l.phone, l.email
      from public.purchases p
      left join public.leads l on l.id = p.lead_id
     where p.tenant_id = p_tenant
       and (p_from is null or p.purchase_date >= p_from)
       and (p_to is null or p.purchase_date <= p_to)
       and (p_course is null or p.product_id = p_course)
       and (p_source is null or p_source = case when p.external_ref like 'tagmango-manual:%' then 'given'
                                                 when p.external_ref like 'tagmango:%' then 'tagmango' else 'crm' end)
       and (v_q is null
            or lower(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) like '%' || v_q || '%'
            or lower(coalesce(l.email, '')) like '%' || v_q || '%'
            or lower(p.name) like '%' || v_q || '%'
            or lower(coalesce(l.extra->>'tagmango_id', '')) = v_q
            or (v_digits is not null and length(v_digits) >= 4 and regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') like '%' || v_digits || '%'))
  )
  select jsonb_build_object(
    'total', (select count(*) from f),
    'stats', (select jsonb_build_object(
                'count', count(*),
                'billed', coalesce(sum(total_amount) filter (where status <> 'cancelled'), 0),
                'paid', coalesce(sum(paid_amount) filter (where status <> 'cancelled'), 0),
                'tagmango', count(*) filter (where source = 'tagmango'),
                'given', count(*) filter (where source = 'given'),
                'crm', count(*) filter (where source = 'crm'),
                'students', count(distinct lead_id)) from f),
    'rows', coalesce((select jsonb_agg(to_jsonb(x) order by x.purchase_date desc, x.purchased_at desc nulls last, x.id) from (
                select * from f order by purchase_date desc, purchased_at desc nulls last, id
                offset greatest(coalesce(p_offset, 0), 0) limit v_lim) x), '[]'::jsonb)
  ) into res;
  return res;
end $$;
grant execute on function public.purchases_page(uuid, text, text, uuid, date, date, int, int) to authenticated;
